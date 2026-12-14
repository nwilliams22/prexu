#!/usr/bin/env bash
# Turn the bd-server relay's server-token mode on, check it, or turn it off.
# Run as root from the repository root, after install.sh:
#
#   sudo relay-server/deploy/bd-server/server-token.sh [--server-id <id>]
#   sudo relay-server/deploy/bd-server/server-token.sh --token-file <path> [--server-id <id>]
#   sudo relay-server/deploy/bd-server/server-token.sh --check
#   sudo relay-server/deploy/bd-server/server-token.sh --rollback
#
# Enable installs the operator's Plex token as the systemd credential
# owner_plex_token (/etc/prexu-relay/owner_plex_token, root:root 0600, loaded
# with LoadCredential=) and writes the drop-in
# /etc/systemd/system/prexu-relay.service.d/server-token.conf, which sets
# PREXU_RELAY_PLEX_SERVER_ID. Then the relay admits the users the Plex server
# is shared with by their server-scoped token.
#
# The token is never on argv, in an environment file, in the unit, in a log
# or in this script's output:
#   - Without --token-file it is read with hidden input from the terminal.
#   - --token-file names a root-only file (0600 or 0400, not a symlink) that
#     holds only the token. The file is deleted once the token is installed.
#   - It goes to plex.tv only as a header read from stdin (curl -H @-).
#   - The script prints only its length and a sha256 prefix.
# Before anything is written, plex.tv must confirm that the token belongs to
# the account in /etc/prexu-relay/relay.env (PREXU_RELAY_OWNER_PLEX_UUID) and
# that this account owns the server. With one owned server, --server-id is
# optional. A re-run that changes nothing does not restart the relay.
#
# The relay restarts, which drops every Watch Together session on it: pick a
# moment when nobody is watching. If it does not come back in server-token
# mode, the script rolls back on its own.
#
# --check   reads the files, the loaded unit and the running relay, prints
#           "server-token mode: on|off|incomplete" and no secrets. Exits 0
#           for on or off, 1 for incomplete. Root sees the credential file too.
# --rollback removes the drop-in and the credential and restarts the relay in
#           today's account-token mode. Doing nothing when both are gone.
#
# Test overrides (not for the live host): PREXU_RELAY_ETC, PREXU_RELAY_SYSTEMD_DIR,
# RELAY_LOCAL, and PLEX_TV_URL, which accepts only https://plex.tv or a
# loopback http:// address.
set -euo pipefail

ETC="${PREXU_RELAY_ETC:-/etc/prexu-relay}"
SYSTEMD_DIR="${PREXU_RELAY_SYSTEMD_DIR:-/etc/systemd/system}"
UNIT=prexu-relay
DROPIN_DIR="$SYSTEMD_DIR/$UNIT.service.d"
DROPIN="$DROPIN_DIR/server-token.conf"
CRED_NAME=owner_plex_token
CRED="$ETC/$CRED_NAME"
ENV_FILE="$ETC/relay.env"
LOCAL="${RELAY_LOCAL:-http://127.0.0.1:9847}"
PLEX_TV="${PLEX_TV_URL:-https://plex.tv}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ID_RE='^[A-Za-z0-9-]{8,128}$'
TOKEN_RE='^[A-Za-z0-9._~+/=-]{8,512}$'

usage() {
  sed -n '2,9p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//' >&2
  exit 2
}

mode=enable token_file="" server_id=""
while [ $# -gt 0 ]; do
  case "$1" in
    --check) mode=check ;;
    --rollback) mode=rollback ;;
    --token-file) token_file="${2:?--token-file needs a path}"; shift ;;
    --server-id) server_id="${2:?--server-id needs an id}"; shift ;;
    -h|--help) usage ;;
    *) echo "unknown argument: $1" >&2; usage ;;
  esac
  shift
done

case "$PLEX_TV" in
  https://plex.tv|http://127.0.0.1:[0-9]*|http://localhost:[0-9]*) ;;
  *) echo "PLEX_TV_URL must be https://plex.tv or a loopback test address" >&2; exit 2 ;;
esac

# Server id with only its first 4 characters shown, for output.
short_id() { printf '%s… (%s characters)' "${1:0:4}" "${#1}"; }

# The server id the drop-in sets, or nothing.
dropin_server_id() {
  [ -f "$DROPIN" ] || return 0
  sed -n 's/^Environment=PREXU_RELAY_PLEX_SERVER_ID=//p' "$DROPIN" | tail -1
}

# `true`, `false` or `unreachable`: what the running relay says about an id.
relay_serves() {
  local out
  out=$(curl -fsS --max-time 5 "$LOCAL/server-auth?machine_id=$1" 2>/dev/null) || { echo unreachable; return; }
  case "$out" in
    *'"server_token_auth":true'*) echo true ;;
    *) echo false ;;
  esac
}

wait_healthy() {
  for _ in $(seq 1 40); do
    [ "$(curl -fsS --max-time 1 "$LOCAL/health" 2>/dev/null || true)" = OK ] && return 0
    sleep 0.5
  done
  return 1
}

need_root() { [ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }; }

check() {
  local sid cred_state="unknown (run as root to see it)" loaded live state
  sid=$(dropin_server_id)
  if [ "$(id -u)" -eq 0 ]; then
    if [ -f "$CRED" ] && [ -s "$CRED" ]; then
      cred_state="present ($(stat -c '%U:%G %a' "$CRED"))"
    else
      cred_state=missing
    fi
  fi
  # The unit plus drop-ins as systemd has them; names the credential's path,
  # never its contents. A pending daemon-reload means the files are not live.
  if systemctl cat "$UNIT" 2>/dev/null | grep -q "^LoadCredential=$CRED_NAME:" \
    && [ "$(systemctl show -p NeedDaemonReload --value "$UNIT" 2>/dev/null)" = no ]; then
    loaded=yes
  else
    loaded=no
  fi
  live=$( [ -n "$sid" ] && relay_serves "$sid" || echo "not asked (no server id)")

  echo "drop-in $DROPIN: $( [ -f "$DROPIN" ] && echo present || echo missing )"
  [ -n "$sid" ] && echo "  server id: $(short_id "$sid")"
  echo "credential $CRED: $cred_state"
  echo "unit loads $CRED_NAME: $loaded"
  echo "relay /server-auth for that server: $live"

  local cred_present=no
  case "$cred_state" in present*) cred_present=yes ;; esac
  if [ -n "$sid" ] && [ "$loaded" = yes ] && [ "$live" = true ] && [ "$cred_state" != missing ]; then
    state=on
  elif [ ! -f "$DROPIN" ] && [ "$loaded" = no ] && [ "$cred_present" = no ]; then
    state=off
  else
    state=incomplete
  fi
  echo "server-token mode: $state"
  case "$state" in
    on) ;;
    off) echo "(account-token mode: friends-only by plex.tv account token)" ;;
    incomplete) echo "re-run server-token.sh to finish, or server-token.sh --rollback" >&2; return 1 ;;
  esac
}

rollback() {
  need_root
  if [ ! -e "$DROPIN" ] && [ ! -e "$CRED" ]; then
    echo "server-token mode already off; nothing changed"
    return 0
  fi
  rm -f "$DROPIN"
  rmdir --ignore-fail-on-non-empty "$DROPIN_DIR" 2>/dev/null || true
  systemctl daemon-reload
  rm -f "$CRED"
  echo "removed $DROPIN and $CRED"
  systemctl restart "$UNIT"
  wait_healthy || { echo "relay did not answer /health after rollback; see journalctl -u $UNIT" >&2; return 1; }
  echo "relay restarted in account-token mode"
  check
}

# plex.tv GET with the token as a header read from stdin; prints the body.
plex_get() {
  printf 'X-Plex-Token: %s\n' "$TOKEN" \
    | curl -fsS --max-time 15 -H @- -H 'Accept: application/json' \
        -H 'X-Plex-Client-Identifier: prexu-relay-install' -H 'X-Plex-Product: Prexu Relay' \
        "$PLEX_TV$1"
}

read_token() {
  if [ -n "$token_file" ]; then
    [ -f "$token_file" ] && [ ! -L "$token_file" ] || { echo "$token_file is not a regular file" >&2; exit 1; }
    local meta
    meta=$(stat -c '%u %a' "$token_file")
    [ "${meta%% *}" = "$(id -u)" ] || { echo "$token_file must be owned by root" >&2; exit 1; }
    case "${meta##* }" in 600|400) ;; *) echo "$token_file must be mode 0600 or 0400 (is ${meta##* })" >&2; exit 1 ;; esac
    TOKEN=$(tr -d '[:space:]' < "$token_file")
  else
    [ -t 0 ] || { echo "no terminal for hidden input; use --token-file <root-only file>" >&2; exit 1; }
    echo "Paste the Plex token of the server owner's account (input hidden), then Enter:"
    read -rs TOKEN
    echo
    TOKEN=$(printf '%s' "$TOKEN" | tr -d '[:space:]')
  fi
  [[ "$TOKEN" =~ $TOKEN_RE ]] || { unset TOKEN; echo "that does not look like a Plex token (8-512 token characters expected)" >&2; exit 1; }
}

enable() {
  need_root
  [ -f "$SYSTEMD_DIR/$UNIT.service" ] || { echo "$SYSTEMD_DIR/$UNIT.service missing: run install.sh first" >&2; exit 1; }
  local owner
  owner=$(sed -n 's/^PREXU_RELAY_OWNER_PLEX_UUID=//p' "$ENV_FILE" 2>/dev/null | tail -1)
  [ -n "$owner" ] || { echo "$ENV_FILE has no PREXU_RELAY_OWNER_PLEX_UUID: run install.sh first" >&2; exit 1; }
  [ -z "$server_id" ] || [[ "$server_id" =~ $ID_RE ]] \
    || { echo "--server-id must be the server's machineIdentifier (letters, digits and '-')" >&2; exit 1; }

  read_token
  local user resources uuid owned
  user=$(plex_get /api/v2/user) || { unset TOKEN; echo "plex.tv did not accept that token" >&2; exit 1; }
  uuid=$(printf '%s' "$user" | python3 -c 'import json,sys; print(json.load(sys.stdin).get("uuid",""))' 2>/dev/null | tr 'A-F' 'a-f')
  if [ "$uuid" != "$owner" ]; then
    unset TOKEN
    echo "that token belongs to another plex.tv account than $ENV_FILE names; use the server owner's token" >&2
    exit 1
  fi
  resources=$(plex_get '/api/v2/resources?includeHttps=1') || { unset TOKEN; echo "plex.tv did not list the account's servers" >&2; exit 1; }
  owned=$(printf '%s' "$resources" | python3 -c '
import json, sys
for r in json.load(sys.stdin):
    if r.get("owned") and "server" in (r.get("provides") or "").split(","):
        print(r.get("clientIdentifier", ""))' 2>/dev/null) || owned=""
  if [ -z "$server_id" ]; then
    server_id=$(dropin_server_id)
  fi
  if [ -z "$server_id" ]; then
    if [ "$(printf '%s\n' "$owned" | grep -c .)" -ne 1 ]; then
      unset TOKEN
      echo "this account owns $(printf '%s\n' "$owned" | grep -c .) Plex servers; pass --server-id <machineIdentifier>" >&2
      exit 1
    fi
    server_id=$owned
  fi
  if ! printf '%s\n' "$owned" | grep -qxF -- "$server_id"; then
    unset TOKEN
    echo "plex.tv does not list server $(short_id "$server_id") as owned by this account" >&2
    exit 1
  fi
  [[ "$server_id" =~ $ID_RE ]] || { unset TOKEN; echo "plex.tv returned an unusable server id" >&2; exit 1; }
  echo "plex.tv: token belongs to the relay owner, who owns server $(short_id "$server_id")"

  local len hash want_dropin changed=no
  len=${#TOKEN}
  hash=$(printf '%s' "$TOKEN" | sha256sum | cut -c1-8)
  if ! [ -f "$CRED" ] || [ "$(tr -d '[:space:]' < "$CRED")" != "$TOKEN" ]; then
    [ -d "$ETC" ] || install -d -m 0700 -o root -g root "$ETC"
    (umask 077; printf '%s\n' "$TOKEN" > "$CRED.new")
    chown root:root "$CRED.new"
    chmod 0600 "$CRED.new"
    mv -f "$CRED.new" "$CRED"
    changed=yes
  fi
  chown root:root "$CRED"
  chmod 0600 "$CRED"
  unset TOKEN
  echo "token installed: $len characters, sha256 prefix $hash"

  want_dropin=$(cat <<EOF
# Written by relay-server/deploy/bd-server/server-token.sh; remove with
# server-token.sh --rollback. Server-token mode: users the Plex server is
# shared with are admitted by their server-scoped token. The operator's Plex
# token is the systemd credential owner_plex_token (root:root 0600); systemd
# hands the service a private copy, never an environment variable or argv.
[Service]
LoadCredential=$CRED_NAME:$CRED
Environment=PREXU_RELAY_PLEX_SERVER_ID=$server_id
EOF
)
  if [ "$(cat "$DROPIN" 2>/dev/null)" != "$want_dropin" ]; then
    install -d -m 0755 "$DROPIN_DIR"
    printf '%s\n' "$want_dropin" > "$DROPIN.new"
    chmod 0644 "$DROPIN.new"
    mv -f "$DROPIN.new" "$DROPIN"
    changed=yes
    echo "drop-in written: $DROPIN"
  fi
  [ -n "$token_file" ] && rm -f "$token_file" && echo "deleted $token_file"

  if [ "$changed" = no ] && [ "$(relay_serves "$server_id")" = true ]; then
    echo "server-token mode already on with this token and server; relay not restarted"
    check
    return
  fi
  systemctl daemon-reload
  systemd-analyze verify "$SYSTEMD_DIR/$UNIT.service" >/dev/null
  systemctl restart "$UNIT"
  if ! wait_healthy || [ "$(relay_serves "$server_id")" != true ]; then
    echo "the relay did not come back in server-token mode; rolling back" >&2
    journalctl -u "$UNIT" -n 20 --no-pager -o cat >&2 2>/dev/null || true
    rollback >&2 || true
    exit 1
  fi
  echo "relay restarted in server-token mode"
  check
  "$HERE/health-check.sh" --local
}

case "$mode" in
  check) check ;;
  rollback) rollback ;;
  enable) enable ;;
esac
