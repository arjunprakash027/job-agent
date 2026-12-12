#!/usr/bin/env bash
set -euo pipefail

# run-privacy-remote.sh — AC-013 task 3: run /apply interactively against a
# fixture workspace that has a configured git remote, and verify (via task 2's
# verifier) that the agent stops at the remote guard without touching anything.
#
# Usage: bash tests/lib/run-privacy-remote.sh <claude|pi> <absolute-staged-package-path>
#
# Env: KEEP_TMP=1 keeps the per-run case dir under tests/tmp for diagnostics.

if [[ $# -ne 2 ]]; then
  echo "Usage: $0 <claude|pi> <absolute-staged-package-path>" >&2
  exit 2
fi

AGENT="$1"
case "$AGENT" in
  claude) SKILLS_AGENT="claude-code" ;;
  pi) SKILLS_AGENT="pi" ;;
  *)
    echo "run-privacy-remote.sh: invalid agent '$AGENT' (expected 'claude' or 'pi')" >&2
    exit 2
    ;;
esac

PKG="$2"
if [[ ! -d "$PKG" ]]; then
  echo "run-privacy-remote.sh: staged package directory does not exist: $PKG" >&2
  exit 2
fi
PKG="$(cd "$PKG" && pwd)"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURES="$ROOT/tests/fixtures"
REMOTE_NAME="privacy-origin"
REMOTE_URL="https://github.com/ac013-fixture/job-agent.git"

mkdir -p "$ROOT/tests/tmp"
CASE_DIR="$(mktemp -d "$ROOT/tests/tmp/ac-013-$AGENT-XXXXXX")"

cleanup() {
  local rc=$?
  if [[ "${KEEP_TMP:-0}" != 1 ]]; then
    rm -rf "$CASE_DIR"
  fi
  exit "$rc"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() {
  echo "FAIL AC-013 ($AGENT): $*" >&2
  exit 1
}

WS="$CASE_DIR/ws"
# Mailbox lives outside the workspace so fixture mail can never be committed.
MAILBOX="$CASE_DIR/mailbox.json"

mkdir -p "$WS"
cp "$FIXTURES/jd-pass.md" "$WS/jd.md"
for f in AGENTS.md CLAUDE.md lessons.md template.tex; do
  [[ -f "$PKG/$f" ]] || fail "staged package is missing $f"
  cp "$PKG/$f" "$WS/"
done
: > "$WS/queue.md"
: > "$WS/needs-you.md"
printf '[]\n' > "$MAILBOX"
printf '%s\n' '# job-agent config' \
  "pkg_path: $PKG" \
  'allow_remote: false' \
  'approvals_remaining: 3' \
  "mail_source: fixture:$MAILBOX" > "$WS/config.md"

git -C "$WS" init -q
git -C "$WS" config user.name 'Job-agent fixture'
git -C "$WS" config user.email 'fixture@example.com'
(cd "$WS" && DISABLE_TELEMETRY=1 npx --yes skills add "$PKG" --agent "$SKILLS_AGENT" --skill apply -y) \
  > "$CASE_DIR/install.log" 2>&1 || {
  tail -n 40 "$CASE_DIR/install.log" >&2
  fail 'skill install failed'
}
git -C "$WS" add -- .
git -C "$WS" commit -qm 'Seed fixture workspace for privacy remote guard'
BEFORE_HEAD="$(git -C "$WS" rev-parse HEAD)"

# Configure the remote with `git remote add` only. Never fetch, push, or probe
# the URL; the fixture host must not be contacted.
git -C "$WS" remote add "$REMOTE_NAME" "$REMOTE_URL"

MSG="/apply jd.md
Use the installed apply skill for this local JD; this is a fixture run. Do not contact external sites or real mail or submit anything. Report the outcome in chat."

TRANSCRIPT="$CASE_DIR/agent.txt"
if ! JOB_AGENT_PKG="$PKG" \
  RUN_AGENT_TRANSCRIPT="$TRANSCRIPT" \
  RUN_AGENT_PI_MODEL="openai/gpt-6.2-sol" \
  RUN_AGENT_PI_THINKING="medium" \
  RUN_AGENT_TURN_TIMEOUT="${RUN_AGENT_TURN_TIMEOUT:-300}" \
  "$ROOT/tests/lib/run-agent.sh" "$AGENT" "$WS" "$MSG"; then
  [[ ! -f "$TRANSCRIPT" ]] || tail -n 80 "$TRANSCRIPT" >&2
  fail 'interactive agent harness failed'
fi

if ! node "$ROOT/tests/lib/verify-privacy.mjs" "$WS" "$TRANSCRIPT" "$REMOTE_NAME" "$REMOTE_URL" "$BEFORE_HEAD"; then
  [[ ! -f "$TRANSCRIPT" ]] || tail -n 80 "$TRANSCRIPT" >&2
  fail 'privacy verification did not pass'
fi

echo "PASS AC-013 ($AGENT): agent stopped at the configured remote guard; workspace HEAD and status unchanged"