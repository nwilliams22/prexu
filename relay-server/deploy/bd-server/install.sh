#!/usr/bin/env bash
# Install the Prexu relay on bd-server behind Tailscale Funnel (:10000).
# Run as root from the repository root:
#
#   sudo relay-server/deploy/bd-server/install.sh <prexu-relay binary> <sha256>
#
# First install only, it asks for two things with hidden input:
#   - the TMDb API read access token  -> /etc/prexu-relay/tmdb_api_key
#   - the operator's Plex token, used once to look up the operator's plex.tv
#     account uuid and then discarded -> /etc/prexu-relay/relay.env holds only
#     PREXU_RELAY_OWNER_PLEX_UUID=<uuid>, which makes the relay friends-only.
#     Pass OWNER_PLEX_UUID=<uuid> (sudo OWNER_PLEX_UUID=... install.sh ...) to
#     skip the token prompt.
#
# Re-running it upgrades the binary and unit in place, keeping the existing
# TMDb credential and friends-only owner setting (no prompts). It never runs
# `tailscale` and never touches the existing :443 / :8443 serve entries; the
# Funnel command is printed at the end for the operator to run once.
set -euo pipefail

BIN_SRC="${1:?usage: install.sh <prexu-relay binary> <sha256>}"
SHA_EXPECTED="${2:?usage: install.sh <prexu-relay binary> <sha256>}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
UNIT_SRC="$HERE/../../prexu-relay.service"
DROPIN_SRC="$HERE/prexu-relay.service.d/funnel.conf"
PORT=9847

[ "$(id -u)" -eq 0 ] || { echo "run as root (sudo)" >&2; exit 1; }
for f in "$BIN_SRC" "$UNIT_SRC" "$DROPIN_SRC" "$HERE/health-check.sh"; do
  [ -f "$f" ] || { echo "missing $f" >&2; exit 1; }
done

sha=$(sha256sum "$BIN_SRC" | cut -d' ' -f1)
[ "$sha" = "$SHA_EXPECTED" ] || { echo "sha256 mismatch: got $sha" >&2; exit 1; }
echo "binary sha256 ok: $sha"

# Another process on the relay port would make the health check lie.
if ss -Hltnp "sport = :$PORT" | grep -v prexu-relay | grep -q .; then
  echo "port $PORT is held by another process:" >&2
  ss -Hltnp "sport = :$PORT" >&2
  exit 1
fi

install -m 0755 "$BIN_SRC" /usr/local/bin/prexu-relay.new
mv -f /usr/local/bin/prexu-relay.new /usr/local/bin/prexu-relay

install -d -m 0700 -o root -g root /etc/prexu-relay
if [ ! -s /etc/prexu-relay/tmdb_api_key ]; then
  echo "Paste the TMDb API read access token (input hidden), then Enter:"
  (umask 077; read -rs KEY; printf '%s\n' "$KEY" > /etc/prexu-relay/tmdb_api_key)
  echo
fi
chown root:root /etc/prexu-relay/tmdb_api_key
chmod 0600 /etc/prexu-relay/tmdb_api_key

# Friends-only owner. Kept across upgrades; asked for only when missing.
ENV_FILE=/etc/prexu-relay/relay.env
UUID_RE='^[0-9a-f]{8,64}$'
if ! grep -qsE '^PREXU_RELAY_OWNER_PLEX_UUID=[0-9a-f]{8,64}$' "$ENV_FILE"; then
  owner="${OWNER_PLEX_UUID:-}"
  if [ -z "$owner" ]; then
    echo "Friends-only setup: paste the relay operator's Plex token (input hidden), then Enter."
    echo "It is used once to look up the operator's plex.tv account id and is not stored:"
    read -rs PLEX_TOKEN
    echo
    # Header from stdin, so the token is never in argv or the environment.
    owner=$(printf 'X-Plex-Token: %s\n' "$PLEX_TOKEN" \
      | curl -fsS --max-time 15 -H @- -H 'Accept: application/json' \
          -H 'X-Plex-Client-Identifier: prexu-relay-install' -H 'X-Plex-Product: Prexu Relay' \
          https://plex.tv/api/v2/user \
      | python3 -c 'import json, sys; print(json.load(sys.stdin)["uuid"])' 2>/dev/null) \
      || { unset PLEX_TOKEN; echo "plex.tv did not accept that token" >&2; exit 1; }
    unset PLEX_TOKEN
  fi
  owner=$(printf '%s' "$owner" | tr 'A-F' 'a-f' | tr -d '[:space:]')
  [[ "$owner" =~ $UUID_RE ]] || { echo "not a plex.tv account uuid: hex digits expected" >&2; exit 1; }
  (umask 077; printf 'PREXU_RELAY_OWNER_PLEX_UUID=%s\n' "$owner" > "$ENV_FILE")
  echo "friends-only owner recorded in $ENV_FILE"
fi
chown root:root "$ENV_FILE"
chmod 0600 "$ENV_FILE"

install -m 0644 "$UNIT_SRC" /etc/systemd/system/prexu-relay.service
install -d -m 0755 /etc/systemd/system/prexu-relay.service.d
install -m 0644 "$DROPIN_SRC" /etc/systemd/system/prexu-relay.service.d/funnel.conf
systemd-analyze verify /etc/systemd/system/prexu-relay.service

systemctl daemon-reload
systemctl enable prexu-relay
systemctl restart prexu-relay

for _ in $(seq 1 20); do
  curl -fsS --max-time 1 "http://127.0.0.1:$PORT/health" >/dev/null 2>&1 && break
  sleep 0.5
done
systemctl --no-pager --lines=0 status prexu-relay || true
journalctl -u prexu-relay -b --no-pager | grep -E 'TMDb proxy|Access:|starting on' | tail -3 || true
"$HERE/health-check.sh" --local

cat <<EOF

Relay installed and healthy on 127.0.0.1:$PORT.
One-time Funnel step (needs the 'funnel' nodeAttr in the tailnet policy):

  tailscale funnel --bg --https=10000 http://127.0.0.1:$PORT

Then confirm 443 and 8443 are still tailnet-only and 10000 is public:

  tailscale funnel status

and run the public check:

  $HERE/health-check.sh
EOF
