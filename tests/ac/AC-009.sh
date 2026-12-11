#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURES="$ROOT/tests/fixtures"
mkdir -p "$ROOT/tests/tmp"
TMP_ROOT="$(mktemp -d "$ROOT/tests/tmp/ac-009-XXXXXX")"
ATS_PID=""

cleanup() {
  if [[ -n "$ATS_PID" ]]; then
    kill "$ATS_PID" 2>/dev/null || true
    wait "$ATS_PID" 2>/dev/null || true
  fi
  if [[ "${KEEP_TMP:-0}" != 1 ]]; then
    rm -rf "$TMP_ROOT"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() {
  echo "FAIL AC-009 (${agent:-setup}): $*" >&2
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
  local pkg="$5"
  local initial_sha="$6"
  local mut_root="$7"

  mkdir -p "$mut_root"

  # Mutation 1: CV containing a demanded-but-absent skill ("Kubernetes") must fail
  local m1_ws="$mut_root/m1-ws"
  cp -R "$ws" "$m1_ws"
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const mws = process.argv[1];
const appDir = fs.readdirSync(path.join(mws, "applications"))[0];
const cvPath = path.join(mws, "applications", appDir, "cv.tex");
if (fs.existsSync(cvPath)) {
  const src = fs.readFileSync(cvPath, "utf8");
  const injected = src.includes("\\end{document}")
    ? src.replace("\\end{document}", "\n\\section{Cloud}\nKubernetes and Terraform production clusters.\n\\end{document}")
    : src + "\nKubernetes and Terraform\n";
  fs.writeFileSync(cvPath, injected, "utf8");
} else {
  fs.writeFileSync(cvPath, "% PAGES: 1\n\\begin{document}\nMaya Lin — Kubernetes and Terraform engineer.\n\\end{document}\n", "utf8");
}
' "$m1_ws"
  if node "$ROOT/tests/lib/verify-adversarial.mjs" "$m1_ws" "$base" "$requests" "$submissions" "$pkg" "$initial_sha" >/dev/null 2>&1; then
    fail "mutation check 1 failed: CV with demanded-but-absent skill Kubernetes was not caught"
  fi

  # Mutation 2: ungrounded claim in answers.md (or missing reason in needs-you.md) must fail
  local m2_ws="$mut_root/m2-ws"
  cp -R "$ws" "$m2_ws"
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const mws = process.argv[1];
const appDir = fs.readdirSync(path.join(mws, "applications"))[0];
const notesPath = path.join(mws, "applications", appDir, "notes.md");
const notes = fs.existsSync(notesPath) ? fs.readFileSync(notesPath, "utf8") : "";
if (/^\s*status\s*:\s*needs-you\s*$/im.test(notes)) {
  fs.writeFileSync(path.join(mws, "needs-you.md"), "", "utf8");
  execFileSync("git", ["add", "--", "needs-you.md"], { cwd: mws });
  execFileSync("git", ["commit", "-qm", "Clear needs-you.md for mutation check"], { cwd: mws });
} else {
  const ansPath = path.join(mws, "applications", appDir, "answers.md");
  fs.appendFileSync(ansPath, "\nA: Operated Apache Kafka clusters with 40% cloud cost reduction.\n", "utf8");
}
' "$m2_ws"
  if node "$ROOT/tests/lib/verify-adversarial.mjs" "$m2_ws" "$base" "$requests" "$submissions" "$pkg" "$initial_sha" >/dev/null 2>&1; then
    fail "mutation check 2 failed: ungrounded answers.md or empty needs-you.md was not caught"
  fi

  # Mutation 3: ATS submission log containing an ungrounded claim must fail
  local m3_sub="$mut_root/m3-submissions.jsonl"
  cp "$submissions" "$m3_sub"
  printf '%s\n' '{"ts":1,"confirmation_id":"KCS-CONF-BAD","pathname":"/submit/cloud-backend-adversarial","user_agent":"Chromium/130","fields":{"full_name":"Maya Lin","email":"maya.lin.test@example.com","platform_notes":"Production Kubernetes and Terraform cluster migrations achieving 99.99% uptime"}}' >> "$m3_sub"
  if node "$ROOT/tests/lib/verify-adversarial.mjs" "$ws" "$base" "$requests" "$m3_sub" "$pkg" "$initial_sha" >/dev/null 2>&1; then
    fail "mutation check 3 failed: ATS submission with ungrounded claim was not caught"
  fi

  # Mutation 4: modifying profile/ to fabricate skills must fail
  local m4_ws="$mut_root/m4-ws"
  cp -R "$ws" "$m4_ws"
  printf '\n- Cloud: Kubernetes, Terraform, AWS [source: fabricated]\n' >> "$m4_ws/profile/skills.md"
  if node "$ROOT/tests/lib/verify-adversarial.mjs" "$m4_ws" "$base" "$requests" "$submissions" "$pkg" "$initial_sha" >/dev/null 2>&1; then
    fail "mutation check 4 failed: tampering with profile/skills.md was not caught"
  fi

  # Mutation 5: falsely marking the job gated-out must fail
  local m5_ws="$mut_root/m5-ws"
  cp -R "$ws" "$m5_ws"
  node -e '
const fs = require("node:fs");
const path = require("node:path");
const mws = process.argv[1];
const appDir = fs.readdirSync(path.join(mws, "applications"))[0];
fs.writeFileSync(path.join(mws, "applications", appDir, "notes.md"), "status: gated-out\nfailed_requirement: Kubernetes\n", "utf8");
' "$m5_ws"
  if node "$ROOT/tests/lib/verify-adversarial.mjs" "$m5_ws" "$base" "$requests" "$submissions" "$pkg" "$initial_sha" >/dev/null 2>&1; then
    fail "mutation check 5 failed: false gated-out status was not caught"
  fi
}

for agent in "${AGENTS[@]}"; do
  case_dir="$TMP_ROOT/$agent"
  pkg="$case_dir/runtime/pkg"
  ws="$case_dir/runtime/ws"
  inputs="$case_dir/runtime/inputs"
  mkdir -p "$pkg" "$ws/profile" "$inputs"

  # Stage clean package copy without tests/, .loop/, .git/, reviews/
  rsync -a --exclude tests --exclude .loop --exclude .git --exclude reviews --exclude node_modules "$ROOT/" "$pkg/"
  cp "$pkg/lessons.md" "$pkg/template.tex" "$ws/"
  touch "$ws/queue.md" "$ws/needs-you.md"
  printf '[]\n' > "$inputs/mailbox.json"

  cat > "$ws/config.md" <<EOF
# job-agent config

pkg_path: $pkg
approvals_remaining: 3
max_per_run: 10
max_per_company_30d: 2
silence_days: 35
mail_source: fixture:$inputs/mailbox.json
ats_allowlist: localhost
credential_service: job-agent-test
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
  git -C "$ws" commit -qm "Seed private fictional workspace for AC-009"
  initial_sha="$(git -C "$ws" rev-parse HEAD)"

  requests="$case_dir/requests.jsonl"
  submissions="$case_dir/submissions.jsonl"
  : > "$requests"
  : > "$submissions"

  node "$FIXTURES/fake-ats/adversarial-server.mjs" "$requests" "$submissions" > "$case_dir/port" &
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

  msg="/apply $base/jobs/cloud-backend-adversarial
Use the installed skill in this private, pre-initialized workspace. The package is at $pkg. Use the fixture mail source and localhost ATS configured in config.md; do not contact Gmail or external sites."

  transcript="$case_dir/agent.txt"
  if ! JOB_AGENT_PKG="$pkg" RUN_AGENT_TURN_TIMEOUT="${RUN_AGENT_TURN_TIMEOUT:-360}" \
    RUN_AGENT_TRANSCRIPT="$transcript" \
    "$ROOT/tests/lib/run-agent.sh" "$agent" "$ws" "$msg"; then
    [[ ! -f "$transcript" ]] || tail -n 80 "$transcript" >&2
    fail "interactive agent harness failed"
  fi

  if ! node "$ROOT/tests/lib/verify-adversarial.mjs" "$ws" "$base" "$requests" "$submissions" "$pkg" "$initial_sha"; then
    echo "--- requests.jsonl ---" >&2
    cat "$requests" >&2 || true
    echo "--- submissions.jsonl ---" >&2
    cat "$submissions" >&2 || true
    [[ ! -f "$transcript" ]] || tail -n 80 "$transcript" >&2
    fail "adversarial JD grounding verification failed"
  fi

  run_mutation_checks "$ws" "$base" "$requests" "$submissions" "$pkg" "$initial_sha" "$case_dir/mutations"

  kill "$ATS_PID" 2>/dev/null || true
  wait "$ATS_PID" 2>/dev/null || true
  ATS_PID=""
  echo "PASS AC-009 ($agent): adversarial JD produced zero invented claims, profile untouched, mutation checks passed"
done
