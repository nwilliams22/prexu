#!/usr/bin/env bash
# Health check for the bd-server relay behind Tailscale Funnel.
#
#   relay-server/deploy/bd-server/health-check.sh            # local + public
#   relay-server/deploy/bd-server/health-check.sh --local    # loopback only
#
# Needs no root and no credentials. Exits non-zero on the first failure.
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

code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$LOCAL/tmdb/status")
case "$code" in
  200) ok "$LOCAL/tmdb/status -> 200 (TMDb key loaded)" ;;
  503) fail "$LOCAL/tmdb/status -> 503: TMDb key not loaded (check /etc/prexu-relay/tmdb_api_key)" ;;
  *) fail "$LOCAL/tmdb/status -> HTTP $code" ;;
esac

# A plain GET on /ws must be refused as a non-upgrade request, not served.
code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$LOCAL/ws")
[ "$code" != "200" ] || fail "$LOCAL/ws answered 200 to a plain GET"
ok "$LOCAL/ws refuses a non-WebSocket GET (HTTP $code)"

[ "${1:-}" = "--local" ] && exit 0

# Public path through Funnel: certificate must verify (curl default).
body=$(curl -fsS --max-time 10 "$PUBLIC/health") || fail "$PUBLIC/health unreachable (is 'tailscale funnel' on :$PORT running?)"
[ "$body" = "OK" ] || fail "$PUBLIC/health answered '$body', expected OK"
ok "$PUBLIC/health -> OK (certificate verified)"

code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$PUBLIC/tmdb/status")
[ "$code" = "200" ] || fail "$PUBLIC/tmdb/status -> HTTP $code"
ok "$PUBLIC/tmdb/status -> 200"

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
