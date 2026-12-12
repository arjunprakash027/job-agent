#!/usr/bin/env bash
set -euo pipefail

# AC-014: Docs let a new user start.
# Checks that README.md covers requirements, install, Ego, Gmail (Claude
# connector in Claude Code, official Google Gmail MCP elsewhere), /start,
# /apply, /sync, needs-you.md and privacy; that AGENTS.md maps each
# capability for Claude Code and Pi; that CLAUDE.md points to AGENTS.md;
# and that every repo file named in a README code block exists.

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"

fail() {
  echo "FAIL AC-014: $*" >&2
  exit 1
}

README="$ROOT/README.md"
AGENTS="$ROOT/AGENTS.md"
CLAUDE="$ROOT/CLAUDE.md"

[[ -f "$README" ]] || fail "README.md does not exist"
[[ -f "$AGENTS" ]] || fail "AGENTS.md does not exist"
[[ -f "$CLAUDE" ]] || fail "CLAUDE.md does not exist"

# --- README.md: required sections and terms -------------------------------

require_in() { # file, description, pattern (extended regex)
  local file="$1" desc="$2" pat="$3"
  grep -Eq "$pat" "$file" || fail "$file is missing $desc (pattern: $pat)"
}

require_in "$README" "a Requirements section" '^#+.*[Rr]equirements'
require_in "$README" "an Install section with 'npx skills add'" '^#+.*[Ii]nstall'
grep -Fq 'npx skills add' "$README" || fail "README.md is missing the install command 'npx skills add'"

require_in "$README" "an Ego browser section" '^#+.*Ego'
grep -Fq 'ego-browser' "$README" || fail "README.md does not mention the ego-browser CLI"

require_in "$README" "a Gmail section" '^#+.*Gmail'
grep -Fq 'Claude Gmail connector' "$README" || fail "README.md does not mention the Claude Gmail connector for Claude Code"
grep -Fq 'gmailmcp.googleapis.com/mcp/v1' "$README" || fail "README.md does not mention the official Google Gmail MCP server URL (gmailmcp.googleapis.com/mcp/v1)"

require_in "$README" "a /start section" '/start'
require_in "$README" "an /apply section" '/apply'
require_in "$README" "a /sync section" '/sync'
grep -Fq 'needs-you.md' "$README" || fail "README.md does not mention needs-you.md"
require_in "$README" "a Privacy section" '^#+.*[Pp]rivacy'

# --- README.md code blocks: repo file references must exist ---------------

# Extract fenced code block bodies, then find tokens that name repo files:
# check.sh, bin/<name>.mjs, bin/<name>.sh. Placeholder prefixes like
# <pkg>/ are stripped before the existence check.
code_blocks="$(awk '/^```/{inblock=!inblock; next} inblock' "$README")"

file_refs="$(printf '%s\n' "$code_blocks" | grep -Eo '(\S*/)?(check\.sh|bin/[A-Za-z0-9_.-]+\.(mjs|sh))' || true)"

for ref in $file_refs; do
  # Strip any placeholder prefix (e.g. <pkg>/, $PKG/, ./) so the path is
  # relative to the repo root: keep from 'bin/' or 'check.sh' onward.
  case "$ref" in
    */bin/*) path="${ref#*/bin/}"; path="bin/$path" ;;
    check.sh) path="check.sh" ;;
    *) path="$ref" ;;
  esac
  [[ -e "$ROOT/$path" ]] || fail "README.md code block names '$ref' but $ROOT/$path does not exist"
done

# --- AGENTS.md: capability mapping for Claude Code and Pi -----------------

require_in "$AGENTS" "a Claude Code column" 'Claude Code'
require_in "$AGENTS" "a Pi column" '\bPi\b'
require_in "$AGENTS" "a Gmail capability mapping" 'Gmail'
require_in "$AGENTS" "a Claude Gmail connector mapping" 'Claude Gmail connector'
require_in "$AGENTS" "a Gmail MCP mapping for non-Claude agents" 'Gmail MCP'
require_in "$AGENTS" "an Ego browser capability mapping" 'Ego'
require_in "$AGENTS" "a Keychain / credential store capability mapping" '[Kk]eychain'
grep -Fq 'credential.mjs' "$AGENTS" || fail "AGENTS.md does not map the credential store capability to bin/credential.mjs"

# --- CLAUDE.md: points to AGENTS.md ----------------------------------------

grep -Fq 'AGENTS.md' "$CLAUDE" || fail "CLAUDE.md does not point to AGENTS.md"

echo "PASS AC-014: README covers requirements, install, Ego, Gmail (Claude connector + Google Gmail MCP), /start, /apply, /sync, needs-you.md and privacy; AGENTS.md maps capabilities for Claude Code and Pi; CLAUDE.md points to AGENTS.md; all repo file references in README code blocks exist"