#!/usr/bin/env bash
# Quick install for itfin-mcp: installs or updates the npm package in ~/.itfin-mcp and sets up
# Claude Code, Codex and Claude Desktop, each in one mode: MCP (the app runs the MCP server) or CLI
# (the agent runs the `itfin` command, guided by an `itfin` skill). Claude Desktop is always MCP. Usage:
#   npx itfin-mcp install [--company acme] [--clients claude,codex,desktop] [--mode claude=cli,codex=mcp]
#                         [--no-permissions | --permissions] [--browser chrome] [--work-start 10:00] [--timezone Europe/Kyiv]
#   curl -fsSL https://raw.githubusercontent.com/steven-tailor/itfin-mcp/main/scripts/install.sh | bash -s -- [same flags]
# The first install asks which apps to install for, in which mode, and the company name. Updates
# reuse the apps, modes and settings of the previous install, kept in <dir>/config.json.
# --clients is the complete list of apps (together with those in --mode): what the installer added
# for any other app is removed. --mode alone changes the named apps and keeps the others.
set -euo pipefail

DIR="${ITFIN_MCP_DIR:-$HOME/.itfin-mcp}"
# What npm installs. Override it to try a local build: ITFIN_MCP_PACKAGE=./itfin-mcp-0.1.0.tgz
PACKAGE="${ITFIN_MCP_PACKAGE:-itfin-mcp@latest}"
CODEX_CONFIG="${CODEX_HOME:-$HOME/.codex}/config.toml"
# Claude Desktop only exists for macOS (and Windows), so Linux has no Desktop config.
DESKTOP_CONFIG=""
[[ "$(uname)" == "Darwin" ]] && DESKTOP_CONFIG="$HOME/Library/Application Support/Claude/claude_desktop_config.json"
CLAUDE_SETTINGS="$HOME/.claude/settings.json"
# Where Claude Code keeps its user-scope MCP servers.
CLAUDE_JSON="${CLAUDE_CONFIG_DIR:-$HOME}/.claude.json"
CLAUDE_SKILL="$HOME/.claude/skills/itfin"
CODEX_SKILL="$HOME/.agents/skills/itfin"
CODEX_RULES="${CODEX_HOME:-$HOME/.codex}/rules/itfin.rules"
BIN="$HOME/.local/bin/itfin"
URL="" BROWSER="" WORK_START="" TIMEZONE="" CLIENTS="" MODES="" PERMISSIONS=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --company) URL="https://$2.itfin.io"; shift 2 ;;
    --url) URL="$2"; shift 2 ;;
    --clients) CLIENTS="${2//,/ }"; shift 2 ;;
    --mode) MODES="${2//,/ }"; shift 2 ;;
    --no-permissions) PERMISSIONS=no; shift ;;
    --permissions) PERMISSIONS=yes; shift ;;
    --browser) BROWSER="$2"; shift 2 ;;
    --work-start) WORK_START="$2"; shift 2 ;;
    --timezone) TIMEZONE="$2"; shift 2 ;;
    --dir) DIR="$2"; shift 2 ;;
    *) echo "Unknown option: $1" >&2; exit 1 ;;
  esac
done

fail() { echo "✗ $*" >&2; exit 1; }
# The itfin command must work from any folder. Node cannot load modules from a folder with a
# backslash, so refuse one before anything is changed.
[[ -z "$DIR" || "$DIR" == /* ]] || DIR="$PWD/$DIR"
[[ "$DIR" != *\\* ]] || fail "The install folder $DIR has a backslash, which Node.js cannot load modules from. Pick another folder with --dir."
# Read answers from the terminal even when the script itself comes from a pipe.
ask() { local prompt="$1" default="${2:-}" answer; read -r -p "$prompt${default:+ [$default]}: " answer </dev/tty || true; echo "${answer:-$default}"; }

case "$(uname)" in
  Darwin) ;;
  Linux)
    command -v secret-tool >/dev/null || fail "On Linux itfin-mcp stores the token with secret-tool. Install it (Debian/Ubuntu: sudo apt install libsecret-tools; Fedora: sudo dnf install libsecret) and a keyring such as GNOME Keyring."
    command -v systemd-run >/dev/null || echo "! systemd-run was not found, so the relogin reminder is off."
    ;;
  *) fail "itfin-mcp needs macOS or Linux." ;;
esac
command -v node >/dev/null || fail "Node.js 22+ is required: https://nodejs.org"
[[ "$(node -p 'process.versions.node.split(".")[0]')" -ge 22 ]] || fail "Node.js 22+ is required (found $(node -v))."
command -v npm >/dev/null || fail "npm is required. It comes with Node.js: https://nodejs.org"

PKG="$DIR/node_modules/itfin-mcp"
# Version of the package installed in folder $1.
version() { node -p 'require(process.argv[1]).version' "$1/node_modules/itfin-mcp/package.json" 2>/dev/null || true; }
OLD_VERSION="$(version "$DIR")"
# Installs before the npm package were a git clone of the repo, which npm can't install into. Only
# a clean clone made by the old installer is replaced, never a checkout someone works in.
LEGACY=""
if [[ -d "$DIR/.git" ]]; then
  ORIGIN="$(git -C "$DIR" remote get-url origin 2>/dev/null || true)"
  [[ "$ORIGIN" =~ ^https://github\.com/steven-tailor/itfin-mcp(\.git)?$ && -z "$(git -C "$DIR" status --porcelain 2>/dev/null)" ]] \
    || fail "$DIR is a git repo other than an itfin-mcp install, or has local changes. Pick another folder with --dir."
  LEGACY=1
  OLD_VERSION="git"
fi

# A git install is replaced only after npm succeeds, so a failed update leaves it working.
TARGET="$DIR"
[[ -n "$LEGACY" ]] && TARGET="$DIR.npm-$$"
echo "→ Installing $PACKAGE from npm"
mkdir -p "$TARGET"
if ! npm install --prefix "$TARGET" --silent --no-audit --no-fund --omit=dev "$PACKAGE"; then
  [[ -n "$LEGACY" ]] && rm -rf "$TARGET"
  fail "npm could not install $PACKAGE."
fi
# Stops after removing the copy made to replace a git clone.
reject() { [[ -z "$LEGACY" ]] || rm -rf "$TARGET"; fail "$*"; }
NEW_VERSION="$(version "$TARGET")"
[[ -n "$NEW_VERSION" ]] || reject "npm did not install itfin-mcp into $DIR."
# This script can be newer than the package npm gets. Find that out before anything is removed, with
# a helper that older packages do not have and that only reads.
node "$TARGET/node_modules/itfin-mcp/scripts/install-helpers.mjs" claude-registration "$CLAUDE_JSON" >/dev/null 2>&1 \
  || reject "The installed itfin-mcp $NEW_VERSION is older than this installer. Wait a few minutes for npm to have the new release, or unset ITFIN_MCP_PACKAGE if you set it, then run the same command again."
if [[ -n "$LEGACY" ]]; then
  echo "→ Replacing the git clone in $DIR with the npm package"
  rm -rf "$DIR"
  mv "$TARGET" "$DIR"
fi
HELPERS="$PKG/scripts/install-helpers.mjs"

# Servers that apps started before this update keep running the old code until they exit. Stop them,
# matching only the node processes (not the wrappers apps launch them with), so no app keeps using
# stale tools. Each app starts a fresh server for its next session, or after a restart.
# The pattern also matches the dist/index.js of a replaced git clone.
STALE=""
# pgrep reads a regular expression, so the folder's special characters are escaped.
DIR_PATTERN="$(printf '%s' "$DIR" | sed 's/[][\.*^$+?(){}|]/\\&/g')"
[[ -n "$OLD_VERSION" && "$OLD_VERSION" != "$NEW_VERSION" ]] && STALE="$(pgrep -f "^[^ ]*node $DIR_PATTERN/(node_modules/itfin-mcp/)?dist/index\.js\$" || true)"
if [[ -n "$STALE" ]]; then
  echo "→ Stopping $(echo "$STALE" | wc -l | tr -d ' ') running itfin-mcp server(s) with the old code"
  kill $STALE 2>/dev/null || true
fi

CONFIG="$DIR/config.json"
SAVED=""
if [[ -f "$CONFIG" ]]; then SAVED="$(node "$HELPERS" read-config "$CONFIG")" || fail "$CONFIG is not valid JSON. Fix or delete it, then run the install again."; fi
saved() { printf '%s\n' "$SAVED" | sed -n "s/^$1=//p" | head -1; }
# Mode of app $2 in a list like "claude=cli desktop=mcp".
mode_in() { local pair; for pair in $1; do [[ "${pair%%=*}" == "$2" ]] && echo "${pair#*=}"; done; return 0; }
# Sets app $1 to mode $2 in APPS.
set_mode() { local pair out=""; for pair in $APPS; do [[ "${pair%%=*}" == "$1" ]] || out+="$pair "; done; APPS="$out$1=$2"; }
# Whether CLI mode may allow read-only commands without asking: a flag, else the previous choice.
[[ -n "$PERMISSIONS" ]] || PERMISSIONS="$(saved permissions)"
[[ -n "$PERMISSIONS" ]] || PERMISSIONS=yes

# Apps and their modes: claude (Claude Code), codex, desktop (Claude Desktop); mcp or cli.
# Updates keep the apps and modes of the previous install. Installs from before config.json are MCP.
PREV_APPS="$(saved apps)"
if [[ -z "$PREV_APPS" ]]; then
  command -v claude >/dev/null && claude mcp get itfin >/dev/null 2>&1 && PREV_APPS+="claude=mcp "
  [[ -f "$CODEX_CONFIG" ]] && grep -q '^\[mcp_servers\.itfin\]$' "$CODEX_CONFIG" && PREV_APPS+="codex=mcp "
  [[ -f "$DESKTOP_CONFIG" ]] && grep -q '"itfin"' "$DESKTOP_CONFIG" && PREV_APPS+="desktop=mcp "
fi
APPS=""
if [[ -n "$CLIENTS$MODES" ]]; then
  for client in $CLIENTS; do mode="$(mode_in "$PREV_APPS" "$client")"; set_mode "$client" "${mode:-mcp}"; done
  for pair in $MODES; do [[ "$pair" == *=* ]] || fail "Use --mode app=mode, e.g. --mode claude=cli."; set_mode "${pair%%=*}" "${pair#*=}"; done
else
  APPS="$PREV_APPS"
fi
if [[ -z "$APPS" ]]; then
  FOUND=()
  command -v claude >/dev/null && FOUND+=("claude=Claude Code=mcp,cli")
  command -v codex >/dev/null && FOUND+=("codex=Codex=mcp,cli")
  [[ -d /Applications/Claude.app || -f "$DESKTOP_CONFIG" ]] && FOUND+=("desktop=Claude Desktop=mcp")
  [[ ${#FOUND[@]} -gt 0 ]] || fail "Install Claude Code, Codex or Claude Desktop first."
  if (: </dev/tty) 2>/dev/null; then
    APPS="$(node "$PKG/scripts/pick-clients.mjs" "${FOUND[@]}")" || fail "Cancelled."
  else
    for found in "${FOUND[@]}"; do APPS+="${found%%=*}=mcp "; done
  fi
fi
APPS="$(echo $APPS)"
for pair in $APPS; do
  app="${pair%%=*}" mode="${pair#*=}"
  [[ "$app" =~ ^(claude|codex|desktop)$ ]] || fail "Unknown app: $app. Use claude, codex or desktop."
  [[ "$app" != desktop || "$(uname)" == "Darwin" ]] || fail "Claude Desktop is not available on Linux."
  [[ "$mode" =~ ^(mcp|cli)$ ]] || fail "Unknown mode for $app: $mode. Use mcp or cli."
  [[ "$pair" != "desktop=cli" ]] || fail "Claude Desktop has no shell, so it can only use MCP mode."
done
# Apps of the previous install that this run doesn't name are dropped when --clients lists the apps.
# Otherwise they keep their mode, and are set up again too, so every registration points at the new
# code and the shared config.json.
ALL_APPS="$APPS" DROPPED=""
for pair in $PREV_APPS; do
  [[ -z "$(mode_in "$APPS" "${pair%%=*}")" ]] || continue
  if [[ -n "$(echo $CLIENTS)" ]]; then DROPPED+=" $pair"; else ALL_APPS+=" $pair"; fi
done
mode_of() { mode_in "$ALL_APPS" "$1"; }
uses_cli() { [[ " $ALL_APPS " == *"=cli "* ]]; }
name_of() { case "$1" in claude) echo "Claude Code" ;; codex) echo "Codex" ;; desktop) echo "Claude Desktop" ;; *) echo "$1" ;; esac; }
for app in claude codex; do
  [[ -z "$(mode_of "$app")" ]] || command -v "$app" >/dev/null \
    || fail "The $app CLI was not found. Install it, or list only your other apps with --clients to remove ITFin from $(name_of "$app")."
done

# The itfin command for CLI mode. Never replace an itfin command that isn't ours.
WRAPPER_MARK="# itfin-mcp CLI wrapper"
if uses_cli && [[ -e "$BIN" ]] && ! grep -qF "$WRAPPER_MARK" "$BIN"; then
  fail "$BIN already exists and is not the itfin-mcp CLI. Remove or rename it, or keep every app in MCP mode."
fi
# Checked before any app is changed, without writing: the command, or the nearest folder that exists.
if uses_cli; then
  writable="$BIN"
  while [[ ! -e "$writable" ]]; do writable="$(dirname "$writable")"; done
  [[ -w "$writable" && ( "$writable" == "$BIN" || ( -d "$writable" && -x "$writable" ) ) ]] \
    || fail "Cannot write $BIN: no permission to change $writable. Fix that, then run the same command again."
fi
# Likewise the skill and the Codex rules file: only files this installer wrote are replaced or removed.
SKILL_MARK="Generated by itfin-mcp install"
RULES_MARK="# Written by itfin-mcp install"
ours() { [[ ! -e "$1" ]] || grep -qF "$2" "$1" 2>/dev/null; }
for pair in "claude=$CLAUDE_SKILL" "codex=$CODEX_SKILL"; do
  skill="${pair#*=}"
  [[ "$(mode_of "${pair%%=*}")" != cli || ! -e "$skill" ]] || { [[ -f "$skill/SKILL.md" ]] && ours "$skill/SKILL.md" "$SKILL_MARK"; } \
    || fail "$skill already exists and is not the itfin-mcp skill. Remove or rename it, or keep that app in MCP mode."
done
# Without permissions the rules file is not written, so someone else's file is no obstacle.
[[ "$(mode_of codex)" != cli || "$PERMISSIONS" != yes ]] || ours "$CODEX_RULES" "$RULES_MARK" \
  || fail "$CODEX_RULES already exists and was not written by itfin-mcp. Remove or rename it."

# Settings: flags, then config.json, then (for installs from before config.json) the env of the
# previous MCP registrations in Claude Code, Codex or Claude Desktop.
PREV=""
if command -v claude >/dev/null; then PREV+="$(claude mcp get itfin 2>/dev/null || true)"$'\n'; fi
if [[ -f "$CODEX_CONFIG" ]]; then PREV+="$(cat "$CODEX_CONFIG")"$'\n'; fi
if [[ -f "$DESKTOP_CONFIG" ]]; then
  PREV+="$(node -e 'const env = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).mcpServers?.itfin?.env ?? {};
    for (const [k, v] of Object.entries(env)) console.log(`${k}=${v}`)' "$DESKTOP_CONFIG" 2>/dev/null || true)"
fi
# Prints the value of KEY from lines like `KEY=value` or `KEY = "value"`.
prev() {
  printf '%s\n' "$PREV" | awk -v k="$1" '{
    sub(/^[ \t]+/, "")
    if (index($0, k) != 1) next
    rest = substr($0, length(k) + 1)
    if (rest !~ /^[ \t]*=/) next
    sub(/^[ \t]*=[ \t]*/, "", rest); gsub(/"/, "", rest); sub(/[ \t]+$/, "", rest)
    print rest; exit
  }'
}

[[ -n "$URL" ]] || URL="$(saved url)"
[[ -n "$URL" ]] || URL="$(prev ITFIN_URL)"
[[ -n "$BROWSER" ]] || BROWSER="$(saved browser)"
[[ -n "$BROWSER" ]] || BROWSER="$(prev ITFIN_BROWSER)"
[[ -n "$WORK_START" ]] || WORK_START="$(saved workStart)"
[[ -n "$WORK_START" ]] || WORK_START="$(prev ITFIN_WORK_START)"
[[ -n "$TIMEZONE" ]] || TIMEZONE="$(saved timezone)"
[[ -n "$TIMEZONE" ]] || TIMEZONE="$(prev ITFIN_TIMEZONE)"

if [[ -z "$URL" ]]; then
  COMPANY="$(ask "Company name in ITFin (acme for https://acme.itfin.io)")"
  COMPANY="$(printf '%s' "$COMPANY" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]')"
  # Also accept a pasted address like https://acme.itfin.io.
  COMPANY="${COMPANY#*://}"; COMPANY="${COMPANY%%.itfin.io*}"
  [[ "$COMPANY" =~ ^[a-z0-9-]+$ ]] || fail "Company name must be letters, digits or dashes, like acme."
  URL="https://$COMPANY.itfin.io"
fi
URL="${URL%/}"
[[ "$URL" =~ ^https?://[^/]+$ ]] || fail "Workspace address must look like https://acme.itfin.io"
echo "→ Workspace: $URL"

# Both modes read the settings from config.json. Settings left empty use the defaults (chrome,
# 10:00, system timezone). The apps keep their old modes there until each app's change is done.
RECORDED="$PREV_APPS"
save_config() { node "$HELPERS" write-config "$CONFIG" "$URL" "$BROWSER" "$WORK_START" "$TIMEZONE" "$PERMISSIONS" $RECORDED; }
# Saves app $1 in mode $2, or takes the app out of the list when there is no $2.
record() {
  local pair out=""
  for pair in $RECORDED; do [[ "${pair%%=*}" == "$1" ]] || out+="$pair "; done
  RECORDED="$out${2:+$1=$2}"
  save_config
}
save_config

ENTRY="$PKG/dist/index.js"
# Absolute path, because Claude Desktop does not see version-manager shims on PATH.
NODE="$(command -v node)"
ENV_PAIRS=("ITFIN_CONFIG=$CONFIG")
ENV_ARGS=(-e "ITFIN_CONFIG=$CONFIG")
cli() { ITFIN_CONFIG="$CONFIG" "$NODE" "$ENTRY" cli "$@"; }

# The CLI skill in folder $1. Removing it deletes only our SKILL.md, and the folder if nothing else is left.
install_skill() { mkdir -p "$1"; printf '%s\n' "$SKILL_TEXT" >"$1/SKILL.md"; }
# Both removals fail only when a file of ours stays.
remove_skill() {
  [[ -f "$1/SKILL.md" ]] && ours "$1/SKILL.md" "$SKILL_MARK" || return 0
  rm -f "$1/SKILL.md" || return 1
  rmdir "$1" 2>/dev/null || true
}
# Removes the Codex rules file if this installer wrote it.
remove_rules() { [[ -f "$CODEX_RULES" ]] && ours "$CODEX_RULES" "$RULES_MARK" || return 0; rm -f "$CODEX_RULES"; }
# Removes the itfin MCP registration of app $1 (claude or codex) and stops unless it is gone, so no
# app ends up with both the server and the CLI skill.
unregister() {
  local name="Claude Code" file="$CLAUDE_JSON" output gone=1 pattern
  if [[ "$1" == claude ]]; then
    # Its exit codes are not documented, so only the file tells whether the entry is gone.
    output="$(claude mcp remove itfin --scope user 2>&1)" || true
    [[ "$(node "$HELPERS" claude-registration "$file")" == no ]] || gone=""
  else
    name="Codex" file="$CODEX_CONFIG"
    # After a failed removal any mention of itfin counts, however the entry is written.
    if output="$(codex mcp remove itfin 2>&1)"; then pattern='^\[mcp_servers\.itfin\]$'; else pattern=itfin; fi
    [[ ! -f "$file" ]] || ! grep -q "$pattern" "$file" || gone=""
  fi
  [[ -n "$gone" ]] || fail "Removing the itfin MCP server from $name failed: $file may still have it.${output:+ $name said: $output} Fix that, then run the same command again."
}
# Removes the registration of app $1, which only its own program can do. $2 is where it is kept.
unregister_dropped() {
  if command -v "$1" >/dev/null; then
    unregister "$1"
  else
    echo "! The $1 program was not found, so an itfin MCP server may still be registered with $(name_of "$1") (in $2)."
  fi
}
# $1 as one word of a shell script, so nothing in a path is run. Not printf %q: dash can't read it all.
sh_quote() { printf "'%s'" "$(printf '%s' "$1" | sed "s/'/'\\\\''/g")"; }

# Writes the itfin command, once. Called when the first app enters CLI mode, not after all apps: if a
# later app fails, the apps already in CLI mode need it.
PATH_HINT="" COMMAND_WRITTEN=""
install_command() {
  [[ -z "$COMMAND_WRITTEN" ]] || return 0
  echo "→ Installing the itfin command in $BIN"
  mkdir -p "$(dirname "$BIN")"
  {
    printf '#!/bin/sh\n%s, written by npx itfin-mcp install.\n' "$WRAPPER_MARK"
    printf '[ -n "${ITFIN_CONFIG:-}" ] || ITFIN_CONFIG=%s\nexport ITFIN_CONFIG\n' "$(sh_quote "$CONFIG")"
    printf 'exec %s %s cli "$@"\n' "$(sh_quote "$NODE")" "$(sh_quote "$ENTRY")"
  } >"$BIN" || fail "Could not write $BIN. Fix that, then run the same command again."
  chmod +x "$BIN"
  [[ ":$PATH:" == *":$(dirname "$BIN"):"* ]] || PATH_HINT=1
  COMMAND_WRITTEN=1
}

# Generated before anything is written, so a failure leaves no half-written SKILL.md.
SKILL_TEXT="" READ_ONLY=()
if uses_cli; then
  SKILL_TEXT="$(cli __skill)" || fail "Could not generate the itfin skill. Run the same command again."
  if [[ "$PERMISSIONS" == yes ]]; then
    COMMANDS="$(cli __read-only)" || fail "Could not list the read-only itfin commands. Run the same command again."
    while IFS= read -r command; do [[ -n "$command" ]] && READ_ONLY+=("$command"); done <<<"$COMMANDS"
  fi
fi

# Removes what this installer added for the dropped apps. An app stays in config.json until it is
# clean, so running the same command again finishes a failed removal.
DESKTOP_HINT=""
for pair in $DROPPED; do
  app="${pair%%=*}" KEPT=""
  case "$app" in
    claude)
      unregister_dropped claude "$CLAUDE_JSON"
      remove_skill "$CLAUDE_SKILL" || KEPT="$CLAUDE_SKILL/SKILL.md"
      node "$HELPERS" claude-permissions "$CLAUDE_SETTINGS" "$CONFIG" >/dev/null \
        || echo "! Could not update $CLAUDE_SETTINGS (is it valid JSON?), so the itfin permission rules stay in it."
      ;;
    codex)
      unregister_dropped codex "$CODEX_CONFIG"
      remove_skill "$CODEX_SKILL" || KEPT="$CODEX_SKILL/SKILL.md"
      remove_rules || KEPT+="${KEPT:+ and }$CODEX_RULES"
      ;;
    desktop)
      if ! OUTPUT="$(node "$HELPERS" desktop-unregister "$DESKTOP_CONFIG")"; then
        echo "! Could not update $DESKTOP_CONFIG (is it valid JSON?), so ITFin is still in Claude Desktop. Fix it, then run the same command again."
        continue
      fi
      [[ -z "$OUTPUT" ]] || DESKTOP_HINT="unload the server"
      ;;
  esac
  if [[ -n "$KEPT" ]]; then
    MESSAGE="Could not remove $KEPT, so $(name_of "$app") stays in the list of apps. Fix that, then run the same command again."
    # An app whose program is gone does not stop the install.
    [[ "$app" != desktop ]] && ! command -v "$app" >/dev/null || fail "$MESSAGE"
    echo "! $MESSAGE"
    continue
  fi
  record "$app"
  echo "→ Removed ITFin from $(name_of "$app") (was in $(echo "${pair#*=}" | tr '[:lower:]' '[:upper:]') mode)"
done

if [[ -n "$(mode_of claude)" ]]; then
  unregister claude
  if [[ "$(mode_of claude)" == cli ]]; then
    install_command
    record claude cli
    echo "→ Setting up Claude Code in CLI mode (skill $CLAUDE_SKILL)"
    install_skill "$CLAUDE_SKILL"
    PERMS="$(node "$HELPERS" claude-permissions "$CLAUDE_SETTINGS" "$CONFIG" ${READ_ONLY[@]+"${READ_ONLY[@]}"})" \
      || echo "! Could not update $CLAUDE_SETTINGS (is it valid JSON?), so Claude Code will ask before every itfin command."
    [[ -n "$PERMS" ]] && echo "→ Allowed read-only itfin commands in $CLAUDE_SETTINGS: $(echo $PERMS)"
  else
    echo "→ Registering the MCP server with Claude Code (user scope)"
    remove_skill "$CLAUDE_SKILL" \
      || fail "Could not remove $CLAUDE_SKILL/SKILL.md, so the MCP server was not registered with Claude Code. Fix that, then run the same command again."
    node "$HELPERS" claude-permissions "$CLAUDE_SETTINGS" "$CONFIG" >/dev/null || true
    record claude mcp
    claude mcp add itfin --scope user "${ENV_ARGS[@]}" -- "$NODE" "$ENTRY" \
      || fail "Claude Code could not register the MCP server (claude mcp add failed). Fix that, then run the same command again."
  fi
fi

if [[ -n "$(mode_of codex)" ]]; then
  unregister codex
  if [[ "$(mode_of codex)" == cli ]]; then
    install_command
    record codex cli
    echo "→ Setting up Codex in CLI mode (skill $CODEX_SKILL)"
    install_skill "$CODEX_SKILL"
    # With commands to allow, the file is written again below.
    remove_rules || [[ ${#READ_ONLY[@]} -gt 0 ]] \
      || fail "Could not remove $CODEX_RULES, so Codex still runs the commands in it without asking. Fix that, then run the same command again."
    if [[ ${#READ_ONLY[@]} -gt 0 ]]; then
      # Allowed commands run outside the Codex sandbox, which blocks the network and the keychain.
      mkdir -p "$(dirname "$CODEX_RULES")"
      { echo "$RULES_MARK: read-only itfin commands. Rewritten on every update."
        for command in "${READ_ONLY[@]}"; do echo "prefix_rule(pattern=[\"itfin\", \"$command\"], decision=\"allow\")"; done
      } >"$CODEX_RULES" || fail "Could not write $CODEX_RULES. Fix that, then run the same command again."
      echo "→ Allowed read-only itfin commands in $CODEX_RULES"
    fi
  else
    echo "→ Registering the MCP server with Codex"
    remove_skill "$CODEX_SKILL" \
      || fail "Could not remove $CODEX_SKILL/SKILL.md, so the MCP server was not registered with Codex. Fix that, then run the same command again."
    remove_rules \
      || fail "Could not remove $CODEX_RULES, so the MCP server was not registered with Codex. Fix that, then run the same command again."
    record codex mcp
    codex mcp add itfin "${ENV_ARGS[@]/#-e/--env}" -- "$NODE" "$ENTRY" \
      || fail "Codex could not register the MCP server (codex mcp add failed). Fix that, then run the same command again."
    # itfin_login waits up to 3 minutes; Codex gives up on tool calls after 60 seconds by default.
    # -i.bak works with both BSD (macOS) and GNU (Linux) sed.
    sed -i.bak '/^\[mcp_servers\.itfin\]$/a\
tool_timeout_sec = 240
' "$CODEX_CONFIG"
    rm -f "$CODEX_CONFIG.bak"
    if [[ "$(uname)" == Linux ]]; then
      # Codex passes MCP servers only a short list of variables. The browser, secret-tool and
      # systemctl need the desktop session ones.
      sed -i.bak '/^\[mcp_servers\.itfin\]$/a\
env_vars = ["DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_RUNTIME_DIR", "XDG_DATA_HOME", "DBUS_SESSION_BUS_ADDRESS"]
' "$CODEX_CONFIG"
      rm -f "$CODEX_CONFIG.bak"
    fi
  fi
fi

if [[ -n "$(mode_of desktop)" ]]; then
  record desktop mcp
  echo "→ Registering the MCP server with Claude Desktop"
  # Replaces only mcpServers.itfin and keeps the rest of the file. The old file is kept as .bak.
  if node "$HELPERS" desktop-register "$DESKTOP_CONFIG" "$NODE" "$ENTRY" "${ENV_PAIRS[@]}"; then
    DESKTOP_HINT="load the server"
  else
    echo "! Could not update $DESKTOP_CONFIG (is it valid JSON?), so Claude Desktop was not registered."
  fi
fi

# Removed only now, when no app uses it any more.
if ! uses_cli && [[ -f "$BIN" ]] && grep -qF "$WRAPPER_MARK" "$BIN"; then
  rm -f "$BIN"
fi

echo
SUMMARY=""
for pair in $ALL_APPS; do
  SUMMARY+="${SUMMARY:+, }$(name_of "${pair%%=*}"): $(echo "${pair#*=}" | tr '[:lower:]' '[:upper:]')"
done
echo "✓ itfin-mcp $NEW_VERSION is installed in $DIR ($SUMMARY)"
[[ -n "$PATH_HINT" ]] && echo "! $(dirname "$BIN") is not on your PATH. Add it: echo 'export PATH=\"\$HOME/.local/bin:\$PATH\"' >> ~/.$([[ "$(uname)" == Darwin ]] && echo zshrc || echo bashrc)"
# Claude Desktop reads its config only at startup. Not quit here: it may be running this script.
[[ -n "$DESKTOP_HINT" ]] && echo "Restart Claude Desktop (Cmd+Q, then open it) to $DESKTOP_HINT."
[[ -n "${STALE:-}" ]] && echo "Open sessions lost the ITFin tools: start a new session, or reconnect itfin with /mcp in Claude Code."
echo "Next: start a new session and ask it to \"log in to ITFin\"."
echo "Run npx itfin-mcp@latest install at any time to update."
