#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TARGET_REPO="${1:-$REPO_ROOT}"

EXPECTED_SKILLS=("apply" "start" "sync")

fail() {
  echo "FAIL AC-001: $*" >&2
  exit 1
}

if [[ ! -d "$TARGET_REPO/skills" ]]; then
  fail "missing skills/ directory in $TARGET_REPO"
fi

# 1. Verify skills/ contains exactly the expected skill folders
FOUND_SKILLS=()
while IFS= read -r dir_name; do
  [[ -n "$dir_name" ]] && FOUND_SKILLS+=("$dir_name")
done < <(find "$TARGET_REPO/skills" -mindepth 1 -maxdepth 1 -type d -exec basename {} \; | sort)

EXPECTED_STR="$(printf '%s\n' "${EXPECTED_SKILLS[@]}")"
FOUND_STR="$(printf '%s\n' "${FOUND_SKILLS[@]}")"

if [[ "$FOUND_STR" != "$EXPECTED_STR" ]]; then
  fail "expected skills (${EXPECTED_SKILLS[*]}), found (${FOUND_SKILLS[*]})"
fi

# 2. Frontmatter lint for each skill
for skill in "${EXPECTED_SKILLS[@]}"; do
  skill_file="$TARGET_REPO/skills/$skill/SKILL.md"
  if [[ ! -f "$skill_file" ]]; then
    fail "missing $skill_file"
  fi

  node -e '
const fs = require("fs");
const [filePath, expectedName] = process.argv.slice(1);
const raw = fs.readFileSync(filePath, "utf8");
const lines = raw.split(/\r?\n/);
if (lines[0] !== "---") {
  console.error(`${filePath}: missing opening frontmatter delimiter ---`);
  process.exit(1);
}
let endIdx = -1;
for (let i = 1; i < lines.length; i++) {
  if (lines[i] === "---") {
    endIdx = i;
    break;
  }
}
if (endIdx === -1) {
  console.error(`${filePath}: missing closing frontmatter delimiter ---`);
  process.exit(1);
}
const fmLines = lines.slice(1, endIdx);
let nameVal = null;
let descVal = null;
for (const line of fmLines) {
  const m = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
  if (!m) continue;
  const key = m[1];
  let val = m[2].trim();
  if ((val.startsWith("\"") && val.endsWith("\"")) || (val.startsWith("\x27") && val.endsWith("\x27"))) {
    val = val.slice(1, -1).trim();
  }
  if (key === "name") nameVal = val;
  if (key === "description") descVal = val;
}
if (nameVal !== expectedName) {
  console.error(`${filePath}: frontmatter name="${nameVal}" does not match folder name "${expectedName}"`);
  process.exit(1);
}
if (!descVal || descVal.length === 0) {
  console.error(`${filePath}: frontmatter description is missing or empty`);
  process.exit(1);
}
' "$skill_file" "$skill" || fail "frontmatter lint failed for $skill"
done

# 3. Verify npx skills add <repo> --list outputs the three skills
LIST_OUT="$(DISABLE_TELEMETRY=1 npx --yes skills add "$TARGET_REPO" --list 2>&1)" || fail "npx skills add --list exited non-zero: $LIST_OUT"
LIST_CLEAN="$(printf '%s' "$LIST_OUT" | perl -pe 's/\e\[[0-9;?]*[A-Za-z]//g')"

for skill in "${EXPECTED_SKILLS[@]}"; do
  if ! printf '%s\n' "$LIST_CLEAN" | rg -q "(^|[[:space:]])${skill}([[:space:]]|$)"; then
    fail "npx skills add --list output missing skill '$skill'"
  fi
done

# 4. Install into a fresh temp workspace for both claude-code and pi (project scope)
mkdir -p "$REPO_ROOT/tests/tmp"
TMP_WS="$(mktemp -d "$REPO_ROOT/tests/tmp/ac-001-XXXXXX")"
cleanup() {
  rm -rf "$TMP_WS"
}
trap cleanup EXIT

git -C "$TMP_WS" init -q

INSTALL_OUT="$(cd "$TMP_WS" && DISABLE_TELEMETRY=1 npx --yes skills add "$TARGET_REPO" --agent claude-code pi --skill '*' -y 2>&1)" || fail "npx skills add failed: $INSTALL_OUT"

for skill in "${EXPECTED_SKILLS[@]}"; do
  claude_path="$TMP_WS/.claude/skills/$skill/SKILL.md"
  pi_path="$TMP_WS/.pi/skills/$skill/SKILL.md"
  if [[ ! -s "$claude_path" ]]; then
    fail "missing or empty installed Claude Code skill at $claude_path"
  fi
  if [[ ! -s "$pi_path" ]]; then
    fail "missing or empty installed Pi skill at $pi_path"
  fi
done

echo "PASS AC-001: skills (${EXPECTED_SKILLS[*]}) listed, frontmatter valid, installed for claude-code and pi"
