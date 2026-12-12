#!/usr/bin/env bash
set -euo pipefail

# AC-013 entry point: privacy guards hold.
# 1. Stage the package (AC-007 exclusions) under tests/tmp/ac-013-*.
# 2. gitleaks on repo history and package content when installed; SKIP (not PASS)
#    when absent, nonzero exit when AC013_REQUIRE_GITLEAKS=1.
# 3. Scrub scan of the staged package.
# 4. Interactive remote-guard run for both Claude and Pi via run-privacy-remote.sh.
#
# Env: KEEP_TMP=1 keeps the staged package for diagnostics.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

if [[ $# -eq 0 ]]; then
  AGENTS=(claude pi)
elif [[ $# -eq 1 && ( "$1" == "claude" || "$1" == "pi" ) ]]; then
  AGENTS=("$1")
else
  echo "Usage: $0 [claude|pi]" >&2
  exit 2
fi

mkdir -p "$ROOT/tests/tmp"
PKG_DIR="$(mktemp -d "$ROOT/tests/tmp/ac-013-pkg-XXXXXX")"

cleanup() {
  if [[ "${KEEP_TMP:-0}" != 1 ]]; then
    rm -rf "$PKG_DIR"
  fi
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM

fail() {
  echo "FAIL AC-013: $*" >&2
  exit 1
}

# Stage the package once; never copy VCS, loop, test, review, or local marker files.
rsync -a \
  --exclude .git \
  --exclude .loop \
  --exclude tests \
  --exclude reviews \
  --exclude node_modules \
  --exclude PLAN-DONE.txt \
  "$ROOT/" "$PKG_DIR/"

# gitleaks: real detection only. Never download, stub, or fake it.
# One documented false-positive allowlist (via GITLEAKS_CONFIG_TOML, no repo
# file): tests/lib/scrub-package.mjs carries fictional fixture values for its
# self-test, and generic-api-key matches `secret: '<value>'`. The allowlist is
# scoped to that exact path and match; all default gitleaks rules stay active
# (verified: a real-shaped AWS key is still detected with this config in place).
GITLEAKS_FALSE_POSITIVE_CONFIG='[[allowlists]]
description = "AC-013 false positive: fictional fixture value in scrubber self-test; tests/ is excluded from the package"
paths = ["tests/lib/scrub-package\\.mjs"]
regexTarget = "match"
regexes = ["secret: .abc123def4."]
'
if command -v gitleaks >/dev/null 2>&1; then
  export GITLEAKS_CONFIG_TOML="$GITLEAKS_FALSE_POSITIVE_CONFIG"
  echo "AC-013: running gitleaks detect on repo history"
  gitleaks detect --source "$ROOT" --redact || fail 'gitleaks detect found secrets in repo history'
  echo "AC-013: running gitleaks detect on staged package content"
  gitleaks detect --no-git --source "$PKG_DIR" --redact || fail 'gitleaks detect found secrets in the staged package'
else
  echo 'SKIP AC-013: gitleaks not installed' >&2
  if [[ "${AC013_REQUIRE_GITLEAKS:-0}" == 1 ]]; then
    fail 'AC013_REQUIRE_GITLEAKS=1 but gitleaks is not installed'
  fi
fi

# Scrub the staged package (task 1's scrubber); exit 1 = finding, 2 = read error.
echo "AC-013: scrubbing staged package"
node "$ROOT/tests/lib/scrub-package.mjs" "$PKG_DIR" || fail 'package scrub scan found a leak or hit a read error'
echo "PASS AC-013 scrub: no emails, phones, Notion/ClickUp IDs, or Intercom internals in the staged package"

# Interactive remote guard for both agents; the runner verifies the stop itself.
# Claude Code's fresh-folder startup is intermittently slow (renderer fallback,
# quota banners), sometimes longer than run-agent.sh's default 8x60s ready
# budget. RUN_AGENT_STARTUP_TIMEOUT is the harness's own knob for that wait;
# raise it so a slow start is not mistaken for a guard failure. The agent must
# still actually stop at the remote guard; this only widens the startup window.
export RUN_AGENT_STARTUP_TIMEOUT="${RUN_AGENT_STARTUP_TIMEOUT:-180}"
for agent in "${AGENTS[@]}"; do
  echo "AC-013: running /apply remote-guard check with $agent"
  if ! bash "$ROOT/tests/lib/run-privacy-remote.sh" "$agent" "$PKG_DIR"; then
    echo "FAIL AC-013 (agent=$agent): remote-guard check failed; preserving diagnostics for re-runs with KEEP_TMP=1" >&2
    export KEEP_TMP=1
    fail "agent '$agent' did not pass the remote guard check"
  fi
done

agents_label="$(IFS=,; echo "${AGENTS[*]}")"
if command -v gitleaks >/dev/null 2>&1; then
  echo "PASS AC-013: gitleaks clean on repo history and package, scrub clean, agents (${agents_label}) stopped at the configured remote guard"
else
  echo "PASS AC-013 (partial): remote-guard checks (${agents_label}) and scrub scan verified; gitleaks was skipped, so this is not full release evidence"
fi