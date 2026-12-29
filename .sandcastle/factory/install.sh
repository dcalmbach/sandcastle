#!/usr/bin/env bash
#
# Sets this machine up as a software factory, step by step. Safe to run again:
# it keeps what is there and does only what is missing. See README.md.
#
#   install.sh           set up, and offer to run it as a service
#   install.sh remove    stop the service and delete its file, nothing else

set -euo pipefail

FACTORY="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$FACTORY/../.." && pwd)"
export FACTORY_HOME="${FACTORY_HOME:-$HOME/.sandcastle-factory}"
CONFIG="$FACTORY_HOME/config.json"
ENV_FILE="$FACTORY_HOME/.env"
OS="$(uname -s)"

MAC_SERVICE="sandcastle.factory"
MAC_FILE="$HOME/Library/LaunchAgents/$MAC_SERVICE.plist"
LINUX_SERVICE="sandcastle-factory"
LINUX_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$LINUX_SERVICE.service"

step() { printf '\n== %s\n' "$1"; }
die() {
  printf '\nStopped: %s\n' "$1" >&2
  exit 1
}

# ask "Question" "default": prints the answer.
ask() {
  local answer
  read -r -p "$1${2:+ [$2]}: " answer || die "no answer to \"$1\"."
  printf '%s' "${answer:-${2:-}}"
}

# yes "Question": succeeds on y or yes; anything else is a no.
yes() {
  case "$(ask "$1 (y/n)" "n")" in
  y | Y | yes | Yes) return 0 ;;
  *) return 1 ;;
  esac
}

cli() { (cd "$REPO" && NODE_OPTIONS=--no-deprecation npm run -s factory:cli -- "$@"); }

# ── The service ───────────────────────────────────────────────────────────

service_loaded() {
  if [[ "$OS" == Darwin ]]; then
    launchctl print "gui/$(id -u)/$MAC_SERVICE" >/dev/null 2>&1
  else
    # "activating" too: a service between two restarts still is one.
    case "$(systemctl --user is-active "$LINUX_SERVICE" 2>/dev/null)" in
    active | activating | reloading) return 0 ;;
    *) return 1 ;;
    esac
  fi
}

stop_service() {
  service_loaded || return 0
  if [[ "$OS" == Linux ]]; then
    systemctl --user stop "$LINUX_SERVICE"
    return
  fi
  launchctl bootout "gui/$(id -u)/$MAC_SERVICE" || true
  # bootout returns before the service is gone, and bootstrap fails until then.
  for _ in $(seq 30); do
    service_loaded || return 0
    sleep 1
  done
  die "launchd did not stop $MAC_SERVICE."
}

# write_service FILE: replaces it only once the new text is complete.
write_service() {
  mkdir -p "$(dirname "$1")"
  cli service >"$1.new"
  mv "$1.new" "$1"
}

start_service() {
  if [[ "$OS" == Darwin ]]; then
    write_service "$MAC_FILE"
    launchctl bootstrap "gui/$(id -u)" "$MAC_FILE"
  else
    write_service "$LINUX_FILE"
    systemctl --user daemon-reload
    systemctl --user enable --now "$LINUX_SERVICE"
    loginctl enable-linger "$(id -un)" ||
      echo "It stops when you log out. To keep it running: sudo loginctl enable-linger $(id -un)"
  fi
}

wait_until_running() {
  echo "Starting (it builds first)..."
  for _ in $(seq 45); do
    if cli running >/dev/null 2>&1; then
      return 0
    fi
    sleep 2
  done
  die "the service did not start. Look at: $FACTORY/monitor.sh log"
}

remove() {
  stop_service
  if [[ "$OS" == Linux && -f "$LINUX_FILE" ]]; then
    systemctl --user disable "$LINUX_SERVICE"
  fi
  if [[ "$OS" == Darwin ]]; then rm -f "$MAC_FILE"; else rm -f "$LINUX_FILE"; fi
  echo "The service is gone. Config, token and logs are still in $FACTORY_HOME."
}

# ── The steps ─────────────────────────────────────────────────────────────

check_tools() {
  local missing=() tool
  local tools=(node npm git gh claude)
  [[ "$OS" == Linux ]] && tools+=(bwrap)
  for tool in "${tools[@]}"; do
    command -v "$tool" >/dev/null 2>&1 || missing+=("$tool")
  done
  if [[ ${#missing[@]} -gt 0 ]]; then
    die "please install: ${missing[*]}
  node, npm  https://nodejs.org (22 or later)
  gh         https://cli.github.com
  claude     https://code.claude.com
  bwrap      the package \"bubblewrap\" (Linux)"
  fi
  local major
  major="$(node -p 'process.versions.node.split(".")[0]')"
  [[ "$major" -ge 22 ]] || die "Node 22 or later is needed, this is $(node -v)."
  git config user.email >/dev/null ||
    die "git has no user.email. Set it with: git config --global user.email YOU@EXAMPLE.COM"
  echo "All there."
}

# Never swaps packages or the build under a factory that may be on a job.
install_packages() {
  local current=no
  [[ "$REPO/node_modules/.package-lock.json" -nt "$REPO/package-lock.json" ]] && current=yes
  if cli running >/dev/null 2>&1; then
    if [[ "$current" == yes ]]; then
      echo "In use by the running factory; a restart builds again."
      return 0
    fi
    service_loaded || die "a factory runs in a terminal, and its packages are out of date. Stop it first."
    echo "The packages are out of date. The service has to stop for the update;"
    echo "a job in progress starts over."
    yes "Stop it?" || die "nothing was changed."
    stop_service
  fi
  if [[ "$current" == yes ]]; then
    echo "Already installed."
  else
    (cd "$REPO" && npm ci)
  fi
  echo "Building..."
  (cd "$REPO" && npm run -s build >/dev/null 2>&1) || die "the build failed. Look at: npm run build"
}

log_in_to_github() {
  gh auth status --hostname github.com >/dev/null 2>&1 ||
    gh auth login --hostname github.com
  echo "Logged in."
}

# Asks for the repos and writes the config; node quotes the answers.
write_config() {
  local machine repo setup check public default=linux
  [[ "$OS" == Darwin ]] && default=mac
  echo "Each machine needs its own name, and must keep it."
  machine="$(ask "Name of this machine" "$default")"
  local answers=()
  while true; do
    repo="$(ask "Repo to watch, as owner/name (empty: no more)")"
    [[ -n "$repo" ]] || break
    if ! public="$(gh api "repos/$repo" --jq '.private | not')"; then
      echo "Can't read $repo with this GitHub login."
      continue
    fi
    if [[ "$public" == true ]]; then
      echo "$repo is public: strangers can write what the agent reads."
      yes "Watch it anyway?" || continue
    fi
    setup="$(ask "  Command before the agent, such as npm ci (empty: none)")"
    check="$(ask "  Command that tests its work, such as npm test (empty: none)")"
    answers+=("$repo" "$setup" "$check" "$public")
  done
  [[ ${#answers[@]} -gt 0 ]] || die "the factory needs at least one repo."
  node -e '
    const [file, machine, ...rest] = process.argv.slice(1);
    const repos = [];
    for (let i = 0; i < rest.length; i += 4) {
      const [repo, setup, check, isPublic] = rest.slice(i, i + 4);
      repos.push({
        repo,
        ...(setup && { setup }),
        ...(check && { check }),
        ...(isPublic === "true" && { allowPublic: true }),
      });
    }
    const text = JSON.stringify({ machine, repos }, null, 2) + "\n";
    require("node:fs").writeFileSync(file, text);
  ' "$CONFIG" "$machine" "${answers[@]}"
  echo "Wrote $CONFIG"
}

# Only the file counts: a service does not see this shell's variables.
has_token() {
  grep -Eqs '^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=.+' "$ENV_FILE"
}

save_token() {
  local token
  echo "The agent needs a Claude token of its own. \"claude setup-token\" makes one."
  if yes "Run it now?"; then
    claude setup-token
  fi
  read -rs -p "Paste the token (it stays invisible): " token || die "no token."
  echo
  # A token copied from a narrow terminal can hold line breaks and spaces.
  token="${token//[[:space:]]/}"
  [[ -n "$token" ]] || die "no token."
  (umask 077 && printf 'CLAUDE_CODE_OAUTH_TOKEN=%s\n' "$token" >>"$ENV_FILE")
  echo "Saved in $ENV_FILE"
}

offer_service() {
  if service_loaded; then
    echo "The service is already installed. A restart takes over config changes;"
    echo "a job in progress starts over."
    yes "Restart it?" || return 0
    stop_service
  else
    if cli running >/dev/null 2>&1; then
      echo "A factory already runs in a terminal. Stop it and run this again for a service."
      return 0
    fi
    if ! yes "Start the factory now, and at every login?"; then
      echo "Start it by hand with: cd $REPO && npm run factory"
      return 0
    fi
  fi
  start_service
  wait_until_running
  echo "The factory is running."
}

install() {
  step "1/7 Tools"
  check_tools
  step "2/7 Packages and build"
  install_packages
  step "3/7 GitHub login"
  log_in_to_github
  step "4/7 Config"
  mkdir -p "$FACTORY_HOME"
  chmod 700 "$FACTORY_HOME"
  if [[ -f "$CONFIG" ]]; then echo "Keeping $CONFIG"; else write_config; fi
  step "5/7 Claude token"
  if has_token; then echo "Keeping $ENV_FILE"; else save_token; fi
  chmod 600 "$ENV_FILE"
  step "6/7 Check and labels"
  cli check
  cli labels
  step "7/7 Service"
  offer_service
  printf '\nDone. See what it does with: %s/monitor.sh\n' "$FACTORY"
}

case "$OS" in
Darwin | Linux) ;;
*) die "the factory runs on macOS and Linux only." ;;
esac

case "${1:-}" in
"") install ;;
remove) remove ;;
*) die "unknown argument \"$1\": use remove, or none." ;;
esac
