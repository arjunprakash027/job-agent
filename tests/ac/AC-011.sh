#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
mkdir -p "$ROOT/tests/tmp"
TMP_ROOT="$(mktemp -d "$ROOT/tests/tmp/ac-011-XXXXXX")"
agent=setup

cleanup() {
  if [[ "${KEEP_TMP:-0}" != 1 ]]; then
    rm -rf "$TMP_ROOT"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() {
  echo "FAIL AC-011 ($agent): $*" >&2
  exit 1
}

if [[ $# -eq 0 ]]; then
  AGENTS=(claude pi)
elif [[ $# -eq 1 && ( "$1" == claude || "$1" == pi ) ]]; then
  AGENTS=("$1")
else
  echo "Usage: $0 [claude|pi]" >&2
  exit 2
fi

for agent in "${AGENTS[@]}"; do
  case_dir="$TMP_ROOT/$agent"
  pkg="$case_dir/runtime/pkg"
  ws="$case_dir/runtime/ws"
  inputs="$case_dir/runtime/inputs"
  mkdir -p "$pkg" "$ws" "$inputs"
  rsync -a --exclude tests --exclude .loop --exclude .git --exclude reviews --exclude node_modules "$ROOT/" "$pkg/"

  mailbox="$inputs/mailbox.json"
  seed="$(node "$ROOT/tests/lib/seed-sync.mjs" "$ws" "$pkg" "$mailbox" "$ROOT/tests/fixtures/mail")" || fail 'failed to seed sync workspace'
  [[ -n "$seed" ]] || fail 'seed-sync.mjs did not output a commit SHA'

  sync_msg="/sync
Use the installed skill in this private, pre-initialized workspace. The package is at $pkg. Use the fixture mail source configured in config.md; do not contact Gmail or external sites. Use file tools for workspace reads and writes."

  transcript1="$case_dir/run1.txt"
  if ! JOB_AGENT_PKG="$pkg" RUN_AGENT_TURN_TIMEOUT="${RUN_AGENT_TURN_TIMEOUT:-300}" RUN_AGENT_TRANSCRIPT="$transcript1" \
    "$ROOT/tests/lib/run-agent.sh" "$agent" "$ws" "$sync_msg"; then
    [[ ! -f "$transcript1" ]] || tail -n 80 "$transcript1" >&2
    fail 'first /sync interactive agent run failed'
  fi

  if ! node "$ROOT/tests/lib/verify-sync.mjs" first-run "$ws" "$seed" "$ROOT/tests/fixtures/mail/expected.json"; then
    [[ ! -f "$transcript1" ]] || tail -n 80 "$transcript1" >&2
    fail 'first-run evidence did not match'
  fi

  after_run1="$(git -C "$ws" rev-parse HEAD)"

  transcript2="$case_dir/run2.txt"
  if ! JOB_AGENT_PKG="$pkg" RUN_AGENT_TURN_TIMEOUT="${RUN_AGENT_TURN_TIMEOUT:-240}" RUN_AGENT_TRANSCRIPT="$transcript2" \
    "$ROOT/tests/lib/run-agent.sh" "$agent" "$ws" "$sync_msg"; then
    [[ ! -f "$transcript2" ]] || tail -n 80 "$transcript2" >&2
    fail 'second /sync interactive agent run failed'
  fi

  if ! node "$ROOT/tests/lib/verify-sync.mjs" second-run "$ws" "$after_run1"; then
    [[ ! -f "$transcript2" ]] || tail -n 80 "$transcript2" >&2
    fail 'second-run idempotency check failed'
  fi

  echo "PASS AC-011 ($agent): outcomes, reviews, needs-you routing, silence reversal, lessons thresholds, and second-run idempotency verified"
done
