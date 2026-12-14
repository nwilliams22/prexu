#!/usr/bin/env bash
# Health check for the bd-server relay behind Tailscale Funnel.
#
#   relay-server/deploy/bd-server/health-check.sh            # local + public
#   relay-server/deploy/bd-server/health-check.sh --local    # loopback only
#
# Needs no root and no credentials. Exits non-zero on the first failure.
# /tmdb/status is gated like every /tmdb/* route, so without a token it must
# answer 401 "You're not authorized"; whether the TMDb key loaded and whether
# the relay is friends-only are read from the journal when it is readable
# (root or the systemd-journal group).
# It also reports server-token mode as on or off. The server id comes from the
# unit's PREXU_RELAY_PLEX_SERVER_ID (systemctl show, no root needed) or from
# RELAY_PLEX_SERVER_ID; with one set, /server-auth must answer true for it on
# loopback and through Funnel. No token and no server id is ever printed.
# Override the endpoints with RELAY_LOCAL / RELAY_PUBLIC_HOST / RELAY_PUBLIC_PORT.
set -euo pipefail

LOCAL="${RELAY_LOCAL:-http://127.0.0.1:9847}"
HOST="${RELAY_PUBLIC_HOST:-bd-server.tail9ac04f.ts.net}"
PORT="${RELAY_PUBLIC_PORT:-10000}"
PUBLIC="https://${HOST}:${PORT}"

fail() { echo "FAIL: $*" >&2; exit 1; }
ok() { echo "ok:   $*"; }

body=$(curl -fsS --max-time 5 "$LOCAL/health") || fail "$LOCAL/health unreachable"
[ "$body" = "OK" ] || fail "$LOCAL/health answered '$body', expected OK"
ok "$LOCAL/health -> OK"

NOT_AUTHORIZED="You're not authorized"
# `refused URL`: the gate answers 401 with exactly the generic text.
refused() {
  local out
  out=$(curl -s -w '\n%{http_code}' --max-time 10 "$1") || fail "$1 unreachable"
  [ "$out" = "$NOT_AUTHORIZED"$'\n'"401" ] || fail "$1 without a token -> '${out//$'\n'/ HTTP }', expected 401 $NOT_AUTHORIZED"
  ok "$1 without a token -> 401 \"$NOT_AUTHORIZED\""
}
refused "$LOCAL/tmdb/status"

# Server-token mode: on when the unit sets a Plex server id.
SERVER_ID="${RELAY_PLEX_SERVER_ID:-}"
if [ -z "$SERVER_ID" ]; then
  SERVER_ID=$(systemctl show -p Environment --value prexu-relay 2>/dev/null \
    | tr ' ' '\n' | sed -n 's/^PREXU_RELAY_PLEX_SERVER_ID=//p' | tail -1 || true)
fi
# `server_auth URL`: true when the relay serves SERVER_ID; no token is sent.
server_auth() {
  local out
  out=$(curl -fsS --max-time 10 "$1/server-auth?machine_id=$SERVER_ID") || fail "$1/server-auth unreachable"
  [ "$out" = '{"server_token_auth":true}' ] \
    || fail "$1/server-auth -> '$out' for the configured server, expected true (see server-token.sh --check)"
  ok "$1/server-auth -> true for the configured server"
}
if [ -n "$SERVER_ID" ]; then
  echo "info: server-token mode: on"
  server_auth "$LOCAL"
else
  echo "info: server-token mode: off"
fi

# Only this run of the unit: an earlier start in the same boot must not pass
# or fail the check.
invocation=$(systemctl show -p InvocationID --value prexu-relay 2>/dev/null || true)
if [ -n "$invocation" ]; then
  journal=$(journalctl "_SYSTEMD_INVOCATION_ID=$invocation" -o cat --no-pager 2>/dev/null || true)
else
  journal=$(journalctl -u prexu-relay -b -o cat --no-pager 2>/dev/null || true)
fi
if [ -n "$journal" ]; then
  tmdb=$(printf '%s\n' "$journal" | grep -E 'TMDb proxy (enabled|disabled)' | tail -1)
  case "$tmdb" in
    *enabled*) ok "journal: TMDb key loaded" ;;
    *) fail "journal: TMDb key not loaded (check /etc/prexu-relay/tmdb_api_key): ${tmdb:-no startup line}" ;;
  esac
  if printf '%s\n' "$journal" | grep -q 'Access: friends-only'; then
    ok "journal: friends-only access"
  else
    access=$(printf '%s\n' "$journal" | grep -E 'Access: ' | head -1)
    fail "journal: relay is not friends-only (check /etc/prexu-relay/relay.env): ${access:-no startup line}"
  fi
  if printf '%s\n' "$journal" | grep -q 'admitted by server token'; then
    [ -n "$SERVER_ID" ] || fail "journal: relay runs server-token mode but the unit sets no server id"
    ok "journal: server-token mode active"
  elif [ -n "$SERVER_ID" ]; then
    fail "journal: server id configured but no server-token startup line"
  fi
else
  echo "skip: journal not readable; run as root to check the TMDb key and friends-only mode"
fi

# A plain GET on /ws must be refused as a non-upgrade request, not served.
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$LOCAL/ws")
[ "$code" != "200" ] || fail "$LOCAL/ws answered 200 to a plain GET"
ok "$LOCAL/ws refuses a non-WebSocket GET (HTTP $code)"

[ "${1:-}" = "--local" ] && exit 0

# Public path through Funnel: certificate must verify (curl default).
body=$(curl -fsS --max-time 10 "$PUBLIC/health") || fail "$PUBLIC/health unreachable (is 'tailscale funnel' on :$PORT running?)"
[ "$body" = "OK" ] || fail "$PUBLIC/health answered '$body', expected OK"
ok "$PUBLIC/health -> OK (certificate verified)"

refused "$PUBLIC/tmdb/status"
[ -z "$SERVER_ID" ] || server_auth "$PUBLIC"

# WebSocket upgrade forwarded through Funnel with an allowed app origin.
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --http1.1 \
  -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
  -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Origin: tauri://localhost' \
  "$PUBLIC/ws" || true)
[ "$code" = "101" ] || fail "$PUBLIC/ws upgrade -> HTTP $code, expected 101"
ok "$PUBLIC/ws upgrade -> 101"

# Negotiated key exchange; record it, expect the post-quantum hybrid.
tls=$(echo | timeout 10 openssl s_client -connect "${HOST}:${PORT}" -servername "$HOST" \
  -groups X25519MLKEM768:X25519 2>&1 || true)
group=$(printf '%s\n' "$tls" | sed -n 's/^Negotiated TLS1.3 group: //p')
verify=$(printf '%s\n' "$tls" | sed -n 's/^Verify return code: //p')
proto=$(printf '%s\n' "$tls" | sed -n 's/^ *Protocol *: //p' | head -1)
echo "tls:  protocol=${proto:-?} group=${group:-?} verify=${verify:-?}"
[ "$group" = "X25519MLKEM768" ] || fail "negotiated group '${group:-none}', expected X25519MLKEM768"
ok "TLS group X25519MLKEM768"
