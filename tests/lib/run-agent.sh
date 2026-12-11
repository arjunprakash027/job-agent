#!/usr/bin/env bash
set -euo pipefail

# Interactive agent harness using herdr-core (hc).
# Usage: run-agent.sh <claude|pi> <workspace> <message> [follow_up_reply ...]

if [[ $# -lt 3 ]]; then
  echo "Usage: $0 <claude|pi> <workspace> <message> [follow_up_reply ...]" >&2
  exit 2
fi

AGENT="$1"
WORKSPACE="$2"
MESSAGE="$3"
shift 3
FOLLOW_UPS=("$@")

case "$AGENT" in
  claude|pi) ;;
  *)
    echo "run-agent.sh: invalid agent '$AGENT' (expected 'claude' or 'pi')" >&2
    exit 2
    ;;
esac

if [[ ! -d "$WORKSPACE" ]]; then
  echo "run-agent.sh: workspace directory does not exist: $WORKSPACE" >&2
  exit 2
fi

if [[ -z "$MESSAGE" ]]; then
  echo "run-agent.sh: message must not be empty" >&2
  exit 2
fi

if ! command -v hc >/dev/null 2>&1; then
  echo "run-agent.sh: hc not found in PATH" >&2
  exit 1
fi

if ! command -v "$AGENT" >/dev/null 2>&1; then
  echo "run-agent.sh: $AGENT not found in PATH" >&2
  exit 1
fi

if ! command -v node >/dev/null 2>&1; then
  echo "run-agent.sh: node not found in PATH" >&2
  exit 1
fi

ABS_WORKSPACE="$(cd "$WORKSPACE" && pwd)"
STARTUP_TIMEOUT="${RUN_AGENT_STARTUP_TIMEOUT:-60}"
TURN_TIMEOUT="${RUN_AGENT_TURN_TIMEOUT:-180}"
MAX_PROMPT_LOOPS="${RUN_AGENT_MAX_PROMPT_LOOPS:-20}"
PI_MODEL="${RUN_AGENT_PI_MODEL:-antigravity/gemini-4-neon}"
PI_THINKING="${RUN_AGENT_PI_THINKING:-medium}"
TERM_NAME="ja-${AGENT}-$$-${RANDOM}"
TERM_CREATED=0

map_message_for_agent() {
  local agent="$1"
  local msg="$2"
  node -e '
const [agent, msg] = process.argv.slice(1);
if (agent === "pi") {
  const m = msg.match(/^\/(start|apply|sync)(\s|$)/);
  if (m) {
    process.stdout.write("/skill:" + m[1] + msg.slice(1 + m[1].length));
    process.exit(0);
  }
} else if (agent === "claude") {
  const m = msg.match(/^\/skill:(start|apply|sync)(\s|$)/);
  if (m) {
    process.stdout.write("/" + m[1] + msg.slice("/skill:".length + m[1].length));
    process.exit(0);
  }
}
process.stdout.write(msg);
' "$agent" "$msg"
}

get_terminal_info() {
  local raw
  raw="$(hc get "$TERM_NAME" --json 2>/dev/null || true)"
  if [[ -z "$raw" ]]; then
    echo "missing missing 0"
    return 0
  fi
  node -e '
try {
  const obj = JSON.parse(process.argv[1]);
  const state = obj.state || "unknown";
  const statusState = (obj.status && obj.status.state) ? obj.status.state : "unknown";
  const turn = typeof obj.turn === "number" ? obj.turn : 0;
  console.log(state + " " + statusState + " " + turn);
} catch {
  console.log("unknown unknown 0");
}
' "$raw"
}

parse_json_field() {
  local raw="$1"
  local field="$2"
  node -e '
try {
  const obj = JSON.parse(process.argv[1]);
  const v = obj[process.argv[2]];
  console.log(v === undefined || v === null ? "" : String(v));
} catch {
  console.log("");
}
' "$raw" "$field"
}

cleanup() {
  local exit_code=$?
  if [[ "$TERM_CREATED" -eq 1 ]]; then
    hc kill "$TERM_NAME" >/dev/null 2>&1 || true
    hc wait --timeout 10 "$TERM_NAME" >/dev/null 2>&1 || true
    hc rm "$TERM_NAME" >/dev/null 2>&1 || true
    if hc get "$TERM_NAME" --json >/dev/null 2>&1; then
      hc kill "$TERM_NAME" >/dev/null 2>&1 || true
      hc wait --timeout 5 "$TERM_NAME" >/dev/null 2>&1 || true
      hc rm "$TERM_NAME" >/dev/null 2>&1 || true
    fi
  fi
  exit "$exit_code"
}
trap cleanup EXIT INT TERM

is_temp_workspace() {
  local tmp_root
  tmp_root="$(cd "${TMPDIR:-/tmp}" 2>/dev/null && pwd -P || echo /tmp)"
  local repo_tmp
  repo_tmp="$(cd "$(dirname "${BASH_SOURCE[0]}")/../tmp" 2>/dev/null && pwd -P || echo /nonexistent)"
  local ws
  ws="$(cd "$ABS_WORKSPACE" && pwd -P)"
  [[ "$ws" == "$repo_tmp"/* || "$ws" == "$tmp_root"/* || "$ws" == /private/tmp/* || "$ws" == /tmp/* ]]
}

# Test Claude agents: dontAsk plus a short allowlist (Edit/Write included). Anything else is denied without a prompt.
CLAUDE_ALLOWED_TOOLS=(
  "Read" "Glob" "Grep" "Edit" "Write"
  "Bash(git:*)" "Bash(pdflatex:*)" "Bash(tectonic:*)" "Bash(pdftotext:*)" "Bash(pdfinfo:*)"
  "Bash(node:*)" "Bash(ego-browser:*)"
  "Bash(security find-generic-password -s job-agent-test:*)"
  "Bash(security add-generic-password -s job-agent-test:*)"
  "Bash(security delete-generic-password -s job-agent-test:*)"
  "Bash(rtk ls:*)" "Bash(rtk git:*)" "Bash(rtk read:*)" "Bash(rtk grep:*)" "Bash(rtk find:*)" "Bash(rtk wc:*)"
  "Bash(command -v:*)" "Bash(which:*)" "Bash(ls:*)" "Bash(cat:*)" "Bash(mkdir:*)" "Bash(rg:*)" "Bash(date:*)" "Bash(wc:*)" "Bash(head:*)" "Bash(sed -n:*)" "Bash(tail:*)"
)

# Scope the Bash rules to the actual package staged by the calling test.
if [[ -n "${JOB_AGENT_PKG:-}" ]]; then
  CLAUDE_ALLOWED_TOOLS+=(
    "Bash(bash $JOB_AGENT_PKG/bin/preflight.sh)"
    "Bash(bash $JOB_AGENT_PKG/check.sh *)"
    "Bash(bash '$JOB_AGENT_PKG/check.sh' *)"
    "Bash(bash '$JOB_AGENT_PKG'/check.sh *)"
    "Bash(bash \"$JOB_AGENT_PKG/check.sh\" *)"
    "Bash(bash \"$JOB_AGENT_PKG\"/check.sh *)"
  )
fi

handle_blocked_prompt() {
  local screen
  screen="$(hc read --lines 0 "$TERM_NAME" 2>/dev/null || true)"
  if [[ "$AGENT" == "claude" ]]; then
    if is_temp_workspace && printf '%s\n' "$screen" | rg -q "Yes, I trust this folder"; then
      local tries=0
      while [[ "$tries" -lt 6 ]]; do
        tries=$((tries + 1))
        if printf '%s\n' "$screen" | rg -q "❯[[:space:]]*(1\.|2\.)?[[:space:]]*Yes, I trust"; then
          hc keys "$TERM_NAME" enter >/dev/null 2>&1 || true
          sleep 0.5
          return 0
        fi
        hc keys "$TERM_NAME" down >/dev/null 2>&1 || true
        sleep 0.3
        screen="$(hc read --lines 0 "$TERM_NAME" 2>/dev/null || true)"
        if ! printf '%s\n' "$screen" | rg -q "Yes, I trust this folder"; then
          return 0
        fi
      done
      return 0
    fi
  fi
  # Policy: never answer permission prompts. Fail the test so the allowlist or the skill gets fixed.
  echo "run-agent.sh: agent is blocked on a prompt the harness must not answer ($AGENT)" >&2
  printf '%s\n' "$screen" | tail -n 25 >&2
  exit 1
}

wait_for_ready() {
  local loops=0
  local state status_state turn
  while [[ "$loops" -lt 8 ]]; do
    loops=$((loops + 1))
    hc wait --timeout "$STARTUP_TIMEOUT" "$TERM_NAME" --json >/dev/null 2>&1 || true
    read -r state status_state turn < <(get_terminal_info)
    if [[ "$state" == "finished" || "$state" == "missing" ]]; then
      echo "run-agent.sh: agent exited during startup ($AGENT)" >&2
      hc read --lines 60 "$TERM_NAME" >&2 || true
      return 1
    fi
    if [[ "$status_state" == "blocked" ]]; then
      handle_blocked_prompt
      continue
    fi
    if [[ "$status_state" == "idle" || "$status_state" == "done" ]]; then
      if [[ "$AGENT" == "claude" ]]; then
        local screen
        screen="$(hc read --lines 30 "$TERM_NAME" 2>/dev/null || true)"
        if printf '%s\n' "$screen" | rg -q "Yes, I trust this folder"; then
          handle_blocked_prompt
          continue
        fi
      fi
      return 0
    fi
  done
  echo "run-agent.sh: agent did not reach ready state ($AGENT)" >&2
  hc read --lines 60 "$TERM_NAME" >&2 || true
  return 1
}

wait_for_turn_end() {
  local loop_count=0
  local state status_state turn
  while [[ "$loop_count" -lt "$MAX_PROMPT_LOOPS" ]]; do
    loop_count=$((loop_count + 1))
    read -r state status_state turn < <(get_terminal_info)

    if [[ "$state" == "finished" || "$state" == "missing" ]]; then
      return 0
    fi

    if [[ "$status_state" == "done" || "$status_state" == "idle" ]]; then
      return 0
    fi

    if [[ "$status_state" == "error" ]]; then
      echo "run-agent.sh: agent entered error state" >&2
      hc read --lines 60 "$TERM_NAME" >&2 || true
      return 1
    fi

    if [[ "$status_state" == "blocked" ]]; then
      handle_blocked_prompt
      hc wait --timeout "$TURN_TIMEOUT" "$TERM_NAME" --json >/dev/null 2>&1 || true
      continue
    fi

    hc wait --timeout "$TURN_TIMEOUT" "$TERM_NAME" --json >/dev/null 2>&1 || true
  done

  echo "run-agent.sh: exceeded max wait loops ($MAX_PROMPT_LOOPS) for $TERM_NAME" >&2
  hc read --lines 60 "$TERM_NAME" >&2 || true
  return 1
}

send_and_wait() {
  local text="$1"
  local attempt=0
  local state status_state prev_turn cur_turn send_out send_rc reason

  while [[ "$attempt" -lt 3 ]]; do
    attempt=$((attempt + 1))
    read -r state status_state prev_turn < <(get_terminal_info)
    if [[ "$status_state" == "blocked" ]]; then
      handle_blocked_prompt
      hc wait --timeout "$STARTUP_TIMEOUT" "$TERM_NAME" --json >/dev/null 2>&1 || true
    fi

    set +e
    send_out="$(hc send --wait --timeout "$TURN_TIMEOUT" "$TERM_NAME" "$text" --json 2>&1)"
    send_rc=$?
    set -e

    reason="$(parse_json_field "$send_out" "reason")"
    read -r state status_state cur_turn < <(get_terminal_info)

    if [[ "$send_rc" -eq 0 && "$reason" != "not_started" ]]; then
      wait_for_turn_end
      return $?
    fi

    if [[ "$status_state" == "working" || "$cur_turn" -gt "$prev_turn" ]]; then
      wait_for_turn_end
      return $?
    fi

    if [[ "$status_state" == "blocked" ]]; then
      handle_blocked_prompt
      hc wait --timeout "$STARTUP_TIMEOUT" "$TERM_NAME" --json >/dev/null 2>&1 || true
      continue
    fi

    hc wait --timeout 10 "$TERM_NAME" --json >/dev/null 2>&1 || true
  done

  echo "run-agent.sh: failed to deliver message to $AGENT ($TERM_NAME): $send_out" >&2
  hc read --lines 60 "$TERM_NAME" >&2 || true
  return 1
}

if [[ "$AGENT" == "claude" ]]; then
  hc run --bg --no-notify --name "$TERM_NAME" --cwd "$ABS_WORKSPACE" -- claude --permission-mode dontAsk --add-dir "$(dirname "$ABS_WORKSPACE")" --allowedTools "${CLAUDE_ALLOWED_TOOLS[@]}" >/dev/null
else
  hc run --bg --no-notify --name "$TERM_NAME" --cwd "$ABS_WORKSPACE" -- pi --model "$PI_MODEL" --thinking "$PI_THINKING" --no-session $(is_temp_workspace && echo --approve) >/dev/null
fi
TERM_CREATED=1

wait_for_ready

record_turn_snapshot() {
  local idx="$1"
  if [[ -n "${RUN_AGENT_TURN_DIR:-}" ]]; then
    node -e 'require("node:fs").mkdirSync(process.argv[1], { recursive: true })' "$RUN_AGENT_TURN_DIR"
    node -e 'process.stdout.write(String(Date.now()) + "\n")' > "$RUN_AGENT_TURN_DIR/turn-${idx}.ts"
    hc read --lines 800 "$TERM_NAME" > "$RUN_AGENT_TURN_DIR/turn-${idx}.txt" 2>/dev/null || true
  fi
}

MAPPED_MESSAGE="$(map_message_for_agent "$AGENT" "$MESSAGE")"
send_and_wait "$MAPPED_MESSAGE"
record_turn_snapshot 0

if [[ "${#FOLLOW_UPS[@]}" -gt 0 ]]; then
  turn_idx=1
  for reply in "${FOLLOW_UPS[@]}"; do
    send_and_wait "$reply"
    record_turn_snapshot "$turn_idx"
    turn_idx=$((turn_idx + 1))
  done
fi

if [[ -n "${RUN_AGENT_TRANSCRIPT:-}" ]]; then
  hc read --lines 200 "$TERM_NAME" > "$RUN_AGENT_TRANSCRIPT" 2>/dev/null || true
fi
