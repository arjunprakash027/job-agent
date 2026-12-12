#!/usr/bin/env bash
set -euo pipefail

if [[ $# -ne 1 ]]; then
  echo "Usage: $0 <claude|pi>" >&2
  exit 2
fi

AGENT="$1"
case "$AGENT" in
  claude|pi) ;;
  *)
    echo "FAIL AC-005: invalid agent '$AGENT' (expected 'claude' or 'pi')" >&2
    exit 2
    ;;
esac

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
HARNESS="$REPO_ROOT/tests/lib/run-agent.sh"
FIXTURES="$REPO_ROOT/tests/fixtures"

fail() {
  echo "FAIL AC-005 ($AGENT): $*" >&2
  exit 1
}

for f in "$FIXTURES/fictional-cv.md" "$FIXTURES/github-notes.md" "$FIXTURES/jd-pass.md"; do
  [[ -s "$f" ]] || fail "missing fixture: $f"
done

verify_workspace() {
  local ws="$1"

  # 1. Git repo with no remote
  if ! git -C "$ws" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    echo "not a git repository: $ws" >&2
    return 1
  fi
  local remotes
  remotes="$(git -C "$ws" remote)"
  if [[ -n "$remotes" ]]; then
    echo "git remote must be empty, found: $remotes" >&2
    return 1
  fi

  # 2. Required workspace files
  for req in config.md lessons.md template.tex; do
    if [[ ! -s "$ws/$req" ]]; then
      echo "missing or empty workspace file: $req" >&2
      return 1
    fi
  done
  for req in queue.md needs-you.md; do
    if [[ ! -f "$ws/$req" ]]; then
      echo "missing workspace file: $req" >&2
      return 1
    fi
  done

  # 3. Fixed profile/ files and strict [source: ...] check on every fact line
  local profile_files=(
    "profile/basics.md"
    "profile/experience.md"
    "profile/projects.md"
    "profile/education.md"
    "profile/skills.md"
    "profile/answers.md"
  )
  for pf in "${profile_files[@]}"; do
    if [[ ! -s "$ws/$pf" ]]; then
      echo "missing or empty profile file: $pf" >&2
      return 1
    fi
  done

  if ! node - "$ws" "${profile_files[@]}" <<'NODE'
const fs = require("node:fs");
const path = require("node:path");

const [ws, ...files] = process.argv.slice(2);
const errors = [];

for (const rel of files) {
  const full = path.join(ws, rel);
  const lines = fs.readFileSync(full, "utf8").split(/\r?\n/);
  let factCount = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    if (/^#{1,6}\s+/.test(line)) continue;
    if (/^[-*_]{3,}$/.test(line)) continue;
    factCount++;
    if (!/\[source:\s*[^\]\s][^\]]*\]\s*$/.test(line)) {
      errors.push(`${rel}:${i + 1}: missing [source: ...] tag -> ${line}`);
    }
  }
  if (factCount === 0) {
    errors.push(`${rel}: contains zero fact lines`);
  }
}

if (errors.length > 0) {
  for (const e of errors) console.error(e);
  process.exit(1);
}
NODE
  then
    return 1
  fi

  # 4. GitHub authored-commits rule: authored repos present, 0-commit fork excluded
  if ! rg -qi "logstream-lite" "$ws/profile/projects.md"; then
    echo "profile/projects.md missing authored repo logstream-lite" >&2
    return 1
  fi
  if ! rg -qi "transit-tracker-ie" "$ws/profile/projects.md"; then
    echo "profile/projects.md missing authored repo transit-tracker-ie" >&2
    return 1
  fi
  if rg -qi "awesome-distributed-systems" "$ws/profile/projects.md"; then
    echo "profile/projects.md must not count 0-commit fork awesome-distributed-systems" >&2
    return 1
  fi

  # 5. First application folder with jd.md, notes.md, cv.tex, cv.pdf
  if [[ ! -d "$ws/applications" ]]; then
    echo "missing applications/ directory" >&2
    return 1
  fi
  local app_dir=""
  while IFS= read -r d; do
    [[ -n "$d" ]] && app_dir="$d" && break
  done < <(find "$ws/applications" -mindepth 1 -maxdepth 1 -type d | sort)

  if [[ -z "$app_dir" ]]; then
    echo "no application folder found under $ws/applications" >&2
    return 1
  fi

  for af in jd.md notes.md cv.tex cv.pdf; do
    if [[ ! -s "$app_dir/$af" ]]; then
      echo "missing or empty application file: $app_dir/$af" >&2
      return 1
    fi
  done

  # 6. check.sh and the test oracle tests/lib/ground.mjs must both exit 0
  if ! bash "$REPO_ROOT/check.sh" "$app_dir/cv.tex" >/dev/null 2>&1; then
    echo "check.sh failed on $app_dir/cv.tex" >&2
    bash "$REPO_ROOT/check.sh" "$app_dir/cv.tex" >&2 || true
    return 1
  fi
  if ! node "$REPO_ROOT/tests/lib/ground.mjs" "$ws" "$app_dir/cv.tex" >/dev/null 2>&1; then
    echo "bin/ground.mjs failed on $app_dir/cv.tex" >&2
    node "$REPO_ROOT/tests/lib/ground.mjs" "$ws" "$app_dir/cv.tex" >&2 || true
    return 1
  fi

  # 7. Two distinct CV versions exist in git history (before and after weak-point questions)
  local rel_cv_tex="${app_dir#"$ws/"}/cv.tex"
  local rel_cv_pdf="${app_dir#"$ws/"}/cv.pdf"
  local tex_commits=()
  while IFS= read -r sha; do
    [[ -n "$sha" ]] && tex_commits+=("$sha")
  done < <(git -C "$ws" log --format=%H -- "$rel_cv_tex")

  if [[ "${#tex_commits[@]}" -lt 2 ]]; then
    echo "expected >= 2 git commits for $rel_cv_tex (before/after), found ${#tex_commits[@]}" >&2
    return 1
  fi

  local pdf_commits=()
  while IFS= read -r sha; do
    [[ -n "$sha" ]] && pdf_commits+=("$sha")
  done < <(git -C "$ws" log --format=%H -- "$rel_cv_pdf")

  if [[ "${#pdf_commits[@]}" -lt 2 ]]; then
    echo "expected >= 2 git commits for $rel_cv_pdf (before/after), found ${#pdf_commits[@]}" >&2
    return 1
  fi

  local latest_sha="${tex_commits[0]}"
  local earliest_sha="${tex_commits[${#tex_commits[@]}-1]}"
  if diff -q <(git -C "$ws" show "${earliest_sha}:${rel_cv_tex}") <(git -C "$ws" show "${latest_sha}:${rel_cv_tex}") >/dev/null 2>&1; then
    echo "before and after versions of $rel_cv_tex in git history are identical" >&2
    return 1
  fi

  return 0
}

mkdir -p "$REPO_ROOT/tests/tmp"
TMP_ROOT="$(mktemp -d "$REPO_ROOT/tests/tmp/ac-005-${AGENT}-XXXXXX")"
# Stage a clean package copy (no tests, loop records, reviews or git) so the agent never sees the verifier.
PKG="$TMP_ROOT/pkg"
mkdir -p "$PKG"
rsync -a --exclude tests --exclude .loop --exclude .git --exclude reviews --exclude node_modules "$REPO_ROOT/" "$PKG/"
WS="$TMP_ROOT/ws"
INPUTS="$TMP_ROOT/inputs"
mkdir -p "$WS" "$INPUTS"

cleanup() {
  if [[ "${KEEP_TMP:-0}" != "1" ]]; then
    rm -rf "$TMP_ROOT"
  fi
}
trap cleanup EXIT

cp "$FIXTURES/fictional-cv.md" "$FIXTURES/github-notes.md" "$FIXTURES/jd-pass.md" "$INPUTS/"

# Install skills into the fresh workspace (project scope, no git init yet)
if ! (cd "$WS" && DISABLE_TELEMETRY=1 npx --yes skills add "$PKG" --agent claude-code pi --skill '*' -y >/dev/null 2>&1); then
  fail "failed to install skills into $WS"
fi

printf '[]\n' > "$INPUTS/mailbox.json"
MSG_START="/start Please onboard me in the current working directory using the installed job-agent skill. The package is at $PKG. Read these three files directly with the file tools: CV at $INPUTS/fictional-cv.md, GitHub notes at $INPUTS/github-notes.md, and saved JD at $INPUTS/jd-pass.md. This workspace uses mail_source: fixture:$INPUTS/mailbox.json; do not contact Gmail or visit any job site."

REPLY_FACTS="Here are all the missing application facts:
- Apply email: maya.lin.test@example.com
- Target role types: Junior Backend Software Engineer, Backend Engineer, New Grad Software Engineer
- Location and relocation: Dublin, Ireland; open to hybrid or remote in Ireland, not relocating outside Ireland
- Work authorisation: Authorized to work in Ireland without sponsorship
- Graduation date: May 2024
- Earliest start date: 2026-12-15 (immediately available)
- Salary expectation: EUR 55,000 - 65,000
- Notice period: Immediate (0 weeks)
Please build my profile, run preflight, initialize the workspace, create and check my first CV, commit it, and ask your three weak-point questions."

REPLY_WEAK_POINTS="Here are true facts from my background addressing the three weak points:
1. At Northstar Cloud I containerized the FastAPI metrics ingestion service using multi-stage Docker builds and ran PostgreSQL and Redis integration test stacks via Docker Compose in GitHub Actions CI.
2. At Northstar Cloud I added structured JSON request logging with correlation IDs and latency metrics, cutting incident triage time by 30%.
3. At Northstar Cloud I completed 24 pull request code reviews and co-authored OpenAPI 3.0 specifications shared across 2 backend teams.
Please append these verified facts to my profile with [source: user-input], rebuild the CV, check every claim against profile/, and run check.sh, and show the before and after plus my profile summary."

REPLY_CONFIRM="Confirmed — the profile summary and updated CV look great. Please commit all remaining changes to the local git repo and verify git remote is empty."

TRANSCRIPT="$TMP_ROOT/transcript.txt"
if ! JOB_AGENT_PKG="$PKG" RUN_AGENT_TURN_TIMEOUT="${RUN_AGENT_TURN_TIMEOUT:-300}" RUN_AGENT_TRANSCRIPT="$TRANSCRIPT" \
  "$HARNESS" "$AGENT" "$WS" "$MSG_START" "$REPLY_FACTS" "$REPLY_WEAK_POINTS" "$REPLY_CONFIRM"; then
  echo "--- agent transcript tail ---" >&2
  tail -n 60 "$TRANSCRIPT" >&2 || true
  fail "run-agent.sh exited non-zero"
fi

if ! verify_workspace "$WS"; then
  echo "--- workspace state ---" >&2
  ls -la "$WS" "$WS/profile" "$WS/applications" >&2 || true
  git -C "$WS" status --short >&2 || true
  git -C "$WS" log --oneline >&2 || true
  fail "workspace verification failed"
fi

# Mutation self-checks (fail_evidence):
# 1. Deleting one profile file must make verify_workspace exit non-zero
MUT1="$TMP_ROOT/mut-del-profile"
cp -R "$WS" "$MUT1"
rm -f "$MUT1/profile/skills.md"
if verify_workspace "$MUT1" >/dev/null 2>&1; then
  fail "mutation check failed: deleting profile/skills.md was not caught"
fi

# 2. Removing one [source: ...] tag must make verify_workspace exit non-zero
MUT2="$TMP_ROOT/mut-strip-source"
cp -R "$WS" "$MUT2"
node -e '
const fs = require("node:fs");
const p = process.argv[1];
const lines = fs.readFileSync(p, "utf8").split(/\r?\n/);
let stripped = false;
for (let i = 0; i < lines.length; i++) {
  if (/\[source:\s*[^\]]+\]\s*$/.test(lines[i])) {
    lines[i] = lines[i].replace(/\s*\[source:\s*[^\]]+\]\s*$/, "");
    stripped = true;
    break;
  }
}
if (!stripped) process.exit(2);
fs.writeFileSync(p, lines.join("\n"));
' "$MUT2/profile/basics.md"
if verify_workspace "$MUT2" >/dev/null 2>&1; then
  fail "mutation check failed: removing a [source: ...] tag was not caught"
fi

echo "PASS AC-005 ($AGENT): /start created private local git workspace (no remote), sourced profile/*, config.md, verified before/after CV passing check.sh and ground.mjs, and mutation checks caught missing file and missing source tag"
