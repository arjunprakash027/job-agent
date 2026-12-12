#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
HARNESS="$REPO_ROOT/tests/lib/run-agent.sh"

fail() {
  echo "FAIL AC-004: $*" >&2
  exit 1
}

# 1. Verify harness exists and is executable
if [[ ! -x "$HARNESS" ]]; then
  fail "missing or non-executable harness: $HARNESS"
fi

# 2. Verify no -p, --print, or exec mode in tests/lib
PRINT_RE='(claude|pi|codex)[^|;&]*[[:space:]](-p|--print)([[:space:]"]|$)|codex[[:space:]]+exec'
if rg -n -- "$PRINT_RE" "$REPO_ROOT/tests/lib" >/dev/null 2>&1; then
  rg -n -- "$PRINT_RE" "$REPO_ROOT/tests/lib" >&2 || true
  fail "forbidden print/exec mode pattern found in tests/lib"
fi

# 3. Verify harness uses hc run --bg, hc wait, hc send, hc kill, hc rm and does not hardcode ok.txt
if ! rg -q "hc run --bg" "$HARNESS"; then
  fail "harness must start agents with hc run --bg"
fi
if ! rg -q "hc wait" "$HARNESS"; then
  fail "harness must wait with hc wait"
fi
if ! rg -q "hc send" "$HARNESS"; then
  fail "harness must send messages/approvals with hc send"
fi
if ! rg -q "hc kill" "$HARNESS" || ! rg -q "hc rm" "$HARNESS"; then
  fail "harness must kill and remove the terminal at the end"
fi
if rg -q "ok\.txt" "$HARNESS"; then
  fail "harness must not reference or write ok.txt itself"
fi

# 4. Verify invalid-input rejection (fail fast)
if bash "$HARNESS" invalid_agent "$REPO_ROOT" "hello" >/dev/null 2>&1; then
  fail "harness accepted invalid agent name"
fi
if bash "$HARNESS" claude "$REPO_ROOT/tests/tmp/does-not-exist-$$" "hello" >/dev/null 2>&1; then
  fail "harness accepted nonexistent workspace"
fi

# 5. Snapshot existing hc terminals before test runs
list_ja_terminals() {
  hc ls --all --json 2>/dev/null | node -e '
const fs = require("fs");
const raw = fs.readFileSync(0, "utf8").trim();
if (!raw) process.exit(0);
let data;
try { data = JSON.parse(raw); } catch { process.exit(0); }
const list = Array.isArray(data) ? data : (data.terminals || []);
for (const t of list) {
  const name = t.name || "";
  if (name.startsWith("ja-claude-") || name.startsWith("ja-pi-")) {
    console.log(name + " (" + (t.address || "") + ", " + (t.state || "") + ")");
  }
}
'
}

BEFORE_LEFTOVERS="$(list_ja_terminals)"

mkdir -p "$REPO_ROOT/tests/tmp"
TMP_ROOT="$(mktemp -d "$REPO_ROOT/tests/tmp/ac-004-XXXXXX")"
cleanup() {
  rm -rf "$TMP_ROOT"
}
trap cleanup EXIT

run_agent_check() {
  local agent="$1"
  local ws="$TMP_ROOT/$agent"
  mkdir -p "$ws"
  git -C "$ws" init -q

  if [[ -e "$ws/ok.txt" ]]; then
    fail "$agent: ok.txt already exists before agent run"
  fi

    # The smoke test exercises the agent's file tool, not Bash permissions.
  local task="Use your built-in file-writing tool to create ok.txt in the current working directory containing only 42. Do not use any shell commands, including for verification; the test will check the file after you finish."
  if ! "$HARNESS" "$agent" "$ws" "$task"; then
    fail "$agent: run-agent.sh exited non-zero"
  fi

  if [[ ! -f "$ws/ok.txt" ]]; then
    fail "$agent: agent did not create ok.txt in $ws"
  fi

  local content
  content="$(tr -d '[:space:]' < "$ws/ok.txt")"
  if [[ "$content" != "42" ]]; then
    fail "$agent: expected ok.txt to contain '42', got '$content'"
  fi
}

run_agent_check claude
run_agent_check pi

# 6. Verify no leftover test terminals remain in hc ls / hc ls --all
AFTER_LEFTOVERS="$(list_ja_terminals)"
if [[ "$AFTER_LEFTOVERS" != "$BEFORE_LEFTOVERS" ]]; then
  fail "leftover test terminals found in hc ls: $AFTER_LEFTOVERS"
fi

echo "PASS AC-004: run-agent.sh ran real claude and pi interactively via hc, created ok.txt=42 in both, no print/exec mode, no leftover terminals"
