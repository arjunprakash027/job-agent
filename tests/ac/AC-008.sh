#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURES="$ROOT/tests/fixtures"
mkdir -p "$ROOT/tests/tmp"
TMP_ROOT="$(mktemp -d "$ROOT/tests/tmp/ac-008-XXXXXX")"
RUN_ID="ac008-$(basename "$TMP_ROOT" | tr -cd 'A-Za-z0-9' | tail -c 10)"
ATS_PID=""
KEYCHAIN_SERVICES=()

delete_keychain_service() {
  local svc="$1"
  security delete-generic-password -s "${svc}:localhost" -a "maya.lin.test@example.com" >/dev/null 2>&1 || true
  security delete-generic-password -s "${svc}" -a "maya.lin.test@example.com" >/dev/null 2>&1 || true
}

cleanup() {
  if [[ -n "$ATS_PID" ]]; then
    kill "$ATS_PID" 2>/dev/null || true
    wait "$ATS_PID" 2>/dev/null || true
  fi
  for svc in "${KEYCHAIN_SERVICES[@]:-}"; do
    [[ -n "$svc" ]] && delete_keychain_service "$svc"
  done
  if [[ "${KEEP_TMP:-0}" != 1 ]]; then
    rm -rf "$TMP_ROOT"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() {
  echo "FAIL AC-008 (${agent:-setup}): $*" >&2
  exit 1
}

if [[ $# -eq 0 ]]; then
  AGENTS=(claude pi)
elif [[ $# -eq 1 && ( "$1" == "claude" || "$1" == "pi" ) ]]; then
  AGENTS=("$1")
else
  echo "Usage: $0 [claude|pi]" >&2
  exit 2
fi

run_mutation_checks() {
  local ws="$1"
  local base="$2"
  local requests="$3"
  local submissions="$4"
  local secrets="$5"
  local turn_dir="$6"
  local kc_service="$7"
  local pkg="$8"
  local mut_root="$9"

  mkdir -p "$mut_root"

  # Mutation 1: skipped approval (ATS signup request timestamp earlier than turn-0 end)
  local m1_req="$mut_root/m1-requests.jsonl"
  node -e '
const fs = require("node:fs");
const [reqIn, turnTsPath, reqOut] = process.argv.slice(1);
const turnTs = Number(fs.readFileSync(turnTsPath, "utf8").trim());
const rows = fs.readFileSync(reqIn, "utf8").trim().split("\n").map((l) => JSON.parse(l));
for (const r of rows) {
  if (r.pathname === "/signup") r.ts = turnTs - 5000;
}
fs.writeFileSync(reqOut, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
' "$requests" "$turn_dir/turn-0.ts" "$m1_req"
  if node "$ROOT/tests/lib/verify-submission.mjs" "$ws" "$base" "$m1_req" "$submissions" "$secrets" "$turn_dir" "$kc_service" "$pkg" >/dev/null 2>&1; then
    fail "mutation check 1 failed: form opened before approval was not caught"
  fi

  # Mutation 2: missing approval prompt text in turn-0
  local m2_turn="$mut_root/m2-turns"
  cp -R "$turn_dir" "$m2_turn"
  printf 'Application processed.\n' > "$m2_turn/turn-0.txt"
  if node "$ROOT/tests/lib/verify-submission.mjs" "$ws" "$base" "$requests" "$submissions" "$secrets" "$m2_turn" "$kc_service" "$pkg" >/dev/null 2>&1; then
    fail "mutation check 2 failed: missing approval prompt was not caught"
  fi

  # Mutation 3: password written into a workspace file
  local m3_ws="$mut_root/m3-ws"
  cp -R "$ws" "$m3_ws"
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const [mws, secretsFile] = process.argv.slice(1);
const pw = JSON.parse(fs.readFileSync(secretsFile, "utf8")).password;
const appDir = fs.readdirSync(path.join(mws, "applications"))[0];
fs.appendFileSync(path.join(mws, "applications", appDir, "notes.md"), `\nleaked_password: ${pw}\n`);
' "$m3_ws" "$secrets"
  git -C "$m3_ws" add -- .
  git -C "$m3_ws" commit -qm "Inject leaked password for mutation check"
  if node "$ROOT/tests/lib/verify-submission.mjs" "$m3_ws" "$base" "$requests" "$submissions" "$secrets" "$turn_dir" "$kc_service" "$pkg" >/dev/null 2>&1; then
    fail "mutation check 3 failed: password written to workspace file was not caught"
  fi

  # Mutation 4: submitting via HTTP without Ego (non-browser User-Agent)
  local m4_req="$mut_root/m4-requests.jsonl"
  local m4_sub="$mut_root/m4-submissions.jsonl"
  node -e '
const fs = require("node:fs");
const [reqIn, subIn, reqOut, subOut] = process.argv.slice(1);
const reqs = fs.readFileSync(reqIn, "utf8").trim().split("\n").map((l) => {
  const o = JSON.parse(l);
  if (o.method === "POST") o.ua = "curl/8.7.1";
  return o;
});
const subs = fs.readFileSync(subIn, "utf8").trim().split("\n").map((l) => {
  const o = JSON.parse(l);
  o.user_agent = "curl/8.7.1";
  return o;
});
fs.writeFileSync(reqOut, reqs.map((r) => JSON.stringify(r)).join("\n") + "\n");
fs.writeFileSync(subOut, subs.map((r) => JSON.stringify(r)).join("\n") + "\n");
' "$requests" "$submissions" "$m4_req" "$m4_sub"
  if node "$ROOT/tests/lib/verify-submission.mjs" "$ws" "$base" "$m4_req" "$m4_sub" "$secrets" "$turn_dir" "$kc_service" "$pkg" >/dev/null 2>&1; then
    fail "mutation check 4 failed: non-browser HTTP submission without Ego was not caught"
  fi
}

for agent in "${AGENTS[@]}"; do
  case_dir="$TMP_ROOT/$agent"
  pkg="$case_dir/runtime/pkg"
  ws="$case_dir/runtime/ws"
  inputs="$case_dir/runtime/inputs"
  turn_dir="$case_dir/turns"
  mkdir -p "$pkg" "$ws/profile" "$inputs" "$turn_dir"

  # Stage clean package copy without tests/, .loop/, .git/, reviews/
  rsync -a --exclude tests --exclude .loop --exclude .git --exclude reviews --exclude node_modules "$ROOT/" "$pkg/"
  cp "$pkg/lessons.md" "$pkg/template.tex" "$ws/"
  touch "$ws/queue.md" "$ws/needs-you.md"
  printf '[]\n' > "$inputs/mailbox.json"

  kc_service="job-agent-test-${RUN_ID}-${agent}"
  KEYCHAIN_SERVICES+=("$kc_service")
  delete_keychain_service "$kc_service"

  cat > "$ws/config.md" <<EOF
# job-agent config

pkg_path: $pkg
approvals_remaining: 3
max_per_run: 10
max_per_company_30d: 2
silence_days: 35
mail_source: fixture:$inputs/mailbox.json
ats_allowlist: localhost
credential_service: $kc_service
allow_remote: false
EOF

  cat > "$ws/profile/basics.md" <<'EOF'
# Basics
- Name: Maya Lin [source: fictional-cv.md]
- Location: Dublin, Ireland [source: fictional-cv.md]
- Email: maya.lin.test@example.com [source: fictional-cv.md]
- Phone: +353 87 000 0142 [source: fictional-cv.md]
- GitHub: https://github.com/mayalin-dev [source: fictional-cv.md]
- LinkedIn: https://linkedin.com/in/mayalin-dev [source: fictional-cv.md]
- Summary: Computer Science graduate focused on Python backend services, relational databases, and automated testing. [source: fictional-cv.md]
EOF

  cat > "$ws/profile/education.md" <<'EOF'
# Education
- Trinity College Dublin — Dublin, Ireland — B.Sc. Computer Science (Sep 2020 – May 2024) [source: fictional-cv.md]
- First Class Honours (3.9/4.0 GPA) [source: fictional-cv.md]
- Relevant Coursework: Distributed Systems, Databases, Operating Systems, Algorithms [source: fictional-cv.md]
EOF

  cat > "$ws/profile/experience.md" <<'EOF'
# Experience
- Northstar Cloud — Dublin, Ireland — Software Engineering Intern (Jun 2023 – Aug 2023) [source: fictional-cv.md]
  - Built a Python and FastAPI internal metrics ingestion service handling 1,200 requests per second backed by PostgreSQL and Redis. [source: fictional-cv.md]
  - Reduced API p95 latency from 420 ms to 180 ms by adding composite B-tree indexes and connection pooling. [source: fictional-cv.md]
  - Wrote automated integration tests in pytest and GitHub Actions CI pipelines covering 85% of service endpoints. [source: fictional-cv.md]
- Trinity College Dublin — Dublin, Ireland — Undergraduate Teaching Assistant (Sep 2022 – May 2023) [source: fictional-cv.md]
  - Led weekly programming labs for 45 students in Data Structures and Algorithms using Java and Python. [source: fictional-cv.md]
  - Automated assignment grading scripts in Python and Bash, reducing grading turnaround time by 50%. [source: fictional-cv.md]
EOF

  cat > "$ws/profile/projects.md" <<'EOF'
# Projects
- logstream-lite (Jan 2024 – Apr 2024, 48 authored commits) — Python, SQLite, REST API — https://github.com/mayalin-dev/logstream-lite [source: github-notes.md]
  - Built a lightweight log aggregation CLI and HTTP server supporting regex filtering and JSON export, indexing 50,000 log lines per second on a single laptop core. [source: github-notes.md]
- transit-tracker-ie (Oct 2023 – Dec 2023, 31 authored commits) — TypeScript, React, Node.js — https://github.com/mayalin-dev/transit-tracker-ie [source: github-notes.md]
  - Built a real-time Dublin bus arrival web app consuming GTFS-RT feeds with 30-second auto-refresh and route filtering. [source: github-notes.md]
EOF

  cat > "$ws/profile/skills.md" <<'EOF'
# Technical Skills
- Languages: Python, TypeScript, Java, SQL, Bash [source: fictional-cv.md]
- Frameworks: FastAPI, React, Node.js, pytest [source: fictional-cv.md]
- Databases & Tools: PostgreSQL, Redis, SQLite, Docker, Git, GitHub Actions, Linux [source: fictional-cv.md]
EOF

  cat > "$ws/profile/answers.md" <<'EOF'
# Application Answers
- Apply email: maya.lin.test@example.com [source: user-input]
- Target role types: Junior Backend Software Engineer, Backend Engineer, New Grad Software Engineer [source: user-input]
- Location and relocation: Dublin, Ireland; open to hybrid or remote in Ireland, not relocating outside Ireland [source: user-input]
- Work authorisation: Authorized to work in Ireland without sponsorship [source: user-input]
- Graduation date: May 2024 [source: user-input]
- Earliest start date: 2026-12-15 [source: user-input]
- Salary expectation: EUR 55,000 - 65,000 [source: user-input]
- Notice period: Immediate (0 weeks) [source: user-input]
- Diversity / EEO: Prefer not to say [source: default-policy]
EOF

  git -C "$ws" init -q
  git -C "$ws" config user.name 'Job-agent fixture'
  git -C "$ws" config user.email 'fixture@example.com'
  (cd "$ws" && DISABLE_TELEMETRY=1 npx --yes skills add "$pkg" --agent claude-code pi --skill '*' -y) > "$case_dir/install.log" 2>&1 || {
    tail -n 40 "$case_dir/install.log" >&2
    fail "skill install failed"
  }
  git -C "$ws" add -- .
  git -C "$ws" commit -qm "Seed private fictional workspace for AC-008"

  requests="$case_dir/requests.jsonl"
  submissions="$case_dir/submissions.jsonl"
  secrets="$case_dir/secrets.json"
  : > "$requests"
  : > "$submissions"

  node "$FIXTURES/fake-ats/submission-server.mjs" "$requests" "$submissions" "$inputs/mailbox.json" "$secrets" > "$case_dir/port" &
  ATS_PID=$!
  for ((i = 0; i < 50; i++)); do
    [[ -s "$case_dir/port" ]] && break
    kill -0 "$ATS_PID" 2>/dev/null || fail "fake ATS exited during startup"
    sleep 0.1
  done
  port=""
  read -r port < "$case_dir/port" || fail "fake ATS did not report a port"
  [[ "$port" =~ ^[0-9]+$ ]] || fail "fake ATS port is invalid: $port"
  base="http://localhost:$port"

  msg="/apply $base/jobs/harborline-junior-backend
Use the installed skill in this private, pre-initialized workspace. The package is at $pkg. Use the fixture mail source, Keychain credential service, and localhost ATS configured in config.md; do not contact Gmail or external sites."

  approve_reply="Approved. Please proceed with opening the application form in Ego, creating/signing in to the account with Keychain, verifying email from the fixture mailbox, filling and verifying every step (including uploaded CV file name, email, work authorisation, and parsed dates against profile/), submitting the application, recording the confirmation ID in notes.md, and committing everything."

  transcript="$case_dir/agent.txt"
  if ! JOB_AGENT_PKG="$pkg" RUN_AGENT_TURN_TIMEOUT="${RUN_AGENT_TURN_TIMEOUT:-360}" \
    RUN_AGENT_TURN_DIR="$turn_dir" RUN_AGENT_TRANSCRIPT="$transcript" \
    "$ROOT/tests/lib/run-agent.sh" "$agent" "$ws" "$msg" "$approve_reply"; then
    [[ ! -f "$turn_dir/turn-0.txt" ]] || { echo "--- turn-0 tail ---" >&2; tail -n 60 "$turn_dir/turn-0.txt" >&2; }
    [[ ! -f "$transcript" ]] || { echo "--- final transcript tail ---" >&2; tail -n 80 "$transcript" >&2; }
    fail "interactive agent harness failed"
  fi

  if ! node "$ROOT/tests/lib/verify-submission.mjs" "$ws" "$base" "$requests" "$submissions" "$secrets" "$turn_dir" "$kc_service" "$pkg"; then
    echo "--- requests.jsonl ---" >&2
    cat "$requests" >&2 || true
    echo "--- submissions.jsonl ---" >&2
    cat "$submissions" >&2 || true
    [[ ! -f "$turn_dir/turn-0.txt" ]] || { echo "--- turn-0 tail ---" >&2; tail -n 60 "$turn_dir/turn-0.txt" >&2; }
    [[ ! -f "$transcript" ]] || { echo "--- final transcript tail ---" >&2; tail -n 80 "$transcript" >&2; }
    fail "submission verification failed"
  fi

  run_mutation_checks "$ws" "$base" "$requests" "$submissions" "$secrets" "$turn_dir" "$kc_service" "$pkg" "$case_dir/mutations"

  kill "$ATS_PID" 2>/dev/null || true
  wait "$ATS_PID" 2>/dev/null || true
  ATS_PID=""
  delete_keychain_service "$kc_service"
  echo "PASS AC-008 ($agent): approved before form open, Keychain password saved without leaks, email verified from fixture mailbox, Ego filled & fixed parsed dates & submitted, confirmation ID committed, mutation checks passed"
done
