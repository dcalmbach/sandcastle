#!/usr/bin/env bash
#
# Shows what the software factory is doing. Changes nothing. See README.md.
#
#   monitor.sh              the factory, its issues and its PRs, once
#   monitor.sh watch [30]   the same, again every 30 seconds
#   monitor.sh agent        follow the agent at work, from job to job
#   monitor.sh log          follow the factory's own log

set -euo pipefail

FACTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$FACTORY/../.." && pwd)"
export FACTORY_HOME="${FACTORY_HOME:-$HOME/.sandcastle-factory}"

die() {
  echo "$1" >&2
  exit 1
}

status() { (cd "$REPO" && NODE_OPTIONS=--no-deprecation npm run -s factory:cli -- status); }

watch_status() {
  local seconds="${1:-30}" text
  [[ "$seconds" =~ ^[1-9][0-9]*$ ]] || die "watch takes a number of seconds."
  while true; do
    # Read first, then clear: the old screen stays while GitHub answers.
    text="$(status 2>&1)" || true
    [[ -t 1 ]] && printf '\033[2J\033[3J\033[H'
    printf '%s\n\n%s, every %s s, Ctrl-C to stop\n' "$text" "$(date +%T)" "$seconds"
    sleep "$seconds"
  done
}

# The log written to last; empty when there is none.
newest_log() {
  local file newest=""
  for file in "$FACTORY_HOME"/logs/*.log; do
    if [[ -f "$file" && (-z "$newest" || "$file" -nt "$newest") ]]; then
      newest="$file"
    fi
  done
  printf '%s' "$newest"
}

TAIL_PID=""
stop_tail() {
  if [[ -n "$TAIL_PID" ]]; then
    kill "$TAIL_PID" 2>/dev/null || true
    wait "$TAIL_PID" 2>/dev/null || true
    TAIL_PID=""
  fi
}

follow_agent() {
  local current="" newest
  trap stop_tail EXIT
  trap 'exit 0' INT TERM
  while true; do
    newest="$(newest_log)"
    if [[ -z "$newest" && -z "$current" ]]; then
      echo "No agent has run on this machine yet. Waiting for the first..."
      current="none"
    elif [[ -n "$newest" && "$newest" != "$current" ]]; then
      stop_tail
      current="$newest"
      printf '\n==> %s\n' "$current"
      tail -n 40 -F "$current" &
      TAIL_PID=$!
    fi
    sleep 2
  done
}

# Every start of the service builds first; its list of files says nothing.
without_build_files() { grep --line-buffered -Ev '^(ESM|DTS|CLI) |is imported from external module'; }

follow_factory() {
  if [[ "$(uname -s)" == Linux ]]; then
    journalctl --user -u sandcastle-factory -o cat -n 1000 -f | without_build_files
    return
  fi
  [[ -f "$FACTORY_HOME/factory.log" ]] ||
    die "No log yet: it exists once the factory has run as a service."
  tail -n 1000 -F "$FACTORY_HOME/factory.log" | without_build_files
}

if [[ ! -d "$REPO/node_modules" || ! -d "$REPO/dist" ]]; then
  die "Not installed yet. Run: $FACTORY/install.sh"
fi

case "${1:-}" in
"") status ;;
watch) watch_status "${2:-}" ;;
agent) follow_agent ;;
log) follow_factory ;;
*) die "Unknown argument \"$1\": use watch, agent, log, or none." ;;
esac
