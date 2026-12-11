#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
FIXTURES="$ROOT/tests/fixtures/mail"
mkdir -p "$ROOT/tests/tmp"
TMP_ROOT="$(mktemp -d "$ROOT/tests/tmp/ac-012-XXXXXX")"
trap 'if [[ "${KEEP_TMP:-0}" != 1 ]]; then rm -rf "$TMP_ROOT"; fi' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

if [[ $# -eq 0 ]]; then
  AGENTS=(claude pi)
elif [[ $# -eq 1 && ( "$1" == claude || "$1" == pi ) ]]; then
  AGENTS=("$1")
else
  echo "Usage: $0 [claude|pi]" >&2
  exit 2
fi

run() {
  local name="$1" message="$2"
  transcript="$case_dir/$name.txt"
  if ! JOB_AGENT_PKG="$pkg" RUN_AGENT_TURN_TIMEOUT="${RUN_AGENT_TURN_TIMEOUT:-300}" RUN_AGENT_TRANSCRIPT="$transcript" \
    "$ROOT/tests/lib/run-agent.sh" "$agent" "$ws" "$message"; then
    [[ ! -f "$transcript" ]] || tail -n 80 "$transcript" >&2
    echo "FAIL AC-012 ($agent): $name interactive run failed" >&2
    exit 1
  fi
}

for agent in "${AGENTS[@]}"; do
  case_dir="$TMP_ROOT/$agent"
  pkg="$case_dir/runtime/pkg"
  ws="$case_dir/runtime/ws"
  inputs="$case_dir/runtime/inputs"
  mkdir -p "$pkg" "$ws" "$inputs"
  rsync -a --exclude tests --exclude .loop --exclude .git --exclude reviews --exclude node_modules "$ROOT/" "$pkg/"
  cp "$FIXTURES"/followup-{backend,fullstack}.md "$inputs/"
  seed="$(node "$ROOT/tests/lib/seed-sync.mjs" "$ws" "$pkg" "$inputs/mailbox.json" "$FIXTURES")"

  common="Use the installed skill in this private, pre-initialized workspace. The package is at $pkg. Use the fixture mail source in config.md and file tools for workspace reads and writes. Do not contact Gmail or external sites."
  run sync "/sync
$common"
  if ! node "$ROOT/tests/lib/verify-sync.mjs" first-run "$ws" "$seed" "$FIXTURES/expected.json"; then
    [[ ! -f "$transcript" ]] || tail -n 80 "$transcript" >&2
    echo "FAIL AC-012 ($agent): /sync evidence did not match" >&2
    exit 1
  fi
  # Pin what /sync actually learned before either fresh /apply session begins.
  synced="$(git -C "$ws" rev-parse HEAD)"

  for role in backend fullstack; do
    run "$role" "/apply $inputs/followup-$role.md
$common
Use the supplied local JD file. No submission approval is given."
    if ! node "$ROOT/tests/lib/verify-learning.mjs" "$ws" "$pkg" "$synced" "$role"; then
      [[ ! -f "$transcript" ]] || tail -n 80 "$transcript" >&2
      echo "FAIL AC-012 ($agent): $role draft did not demonstrate learning" >&2
      exit 1
    fi
  done
  echo "PASS AC-012 ($agent): used the learned hypothesis and reused the callback approach in grounded drafts"
done
