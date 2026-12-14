#!/usr/bin/env bash
# Test server-token.sh and health-check.sh against a real relay binary, with a
# stub plex.tv on loopback. Never run this on bd-server.
#
#   test-server-token.sh <prexu-relay binary>             # temp root, no root needed
#   sudo test-server-token.sh --systemd <prexu-relay binary>   # throwaway machine (CI)
#
# Temp-root mode puts every file under a temp directory and fakes systemctl:
# "restart" starts the relay the way the unit would, copying each
# LoadCredential= file into a private $CREDENTIALS_DIRECTORY and applying
# Environment= lines from the drop-ins. --systemd runs install.sh for real on
# a disposable host (a CI runner), so systemd itself loads the credential.
#
# Both modes check: the credential and drop-in are written with the right
# owner and modes, the relay answers /server-auth true, --check and
# health-check report the mode, a re-run changes nothing, bad input is
# refused, rollback restores account-token mode, and the token appears in no
# output, unit property, drop-in, environment file or log.
set -euo pipefail

SYSTEMD=no
if [ "${1:-}" = "--systemd" ]; then SYSTEMD=yes; shift; fi
RELAY_BIN="$(realpath "${1:?usage: test-server-token.sh [--systemd] <prexu-relay binary>}")"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT="$HERE/server-token.sh"
HEALTH="$HERE/health-check.sh"

T=$(mktemp -d)
OWNER_UUID=0123456789abcdef0123456789abcdef
SERVER_ID=ci0server0machine0id0000000000000000001
TOKEN="tok-$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)"
OTHER_TOKEN="other-$(head -c 18 /dev/urandom | base64 | tr -dc 'A-Za-z0-9' | head -c 20)"
PLEX_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
export PLEX_TV_URL="http://127.0.0.1:$PLEX_PORT"
PIDS=()

cleanup() {
  local rc=$?
  for p in "${PIDS[@]}"; do kill "$p" 2>/dev/null || true; done
  if [ "$SYSTEMD" = no ] && [ -f "$T/relay.pid" ]; then kill "$(cat "$T/relay.pid")" 2>/dev/null || true; fi
  rm -rf "$T"
  exit $rc
}
trap cleanup EXIT

pass() { echo "PASS: $*"; }
die() { echo "FAIL: $*" >&2; exit 1; }
# `run NAME CMD...`: run, keep stdout+stderr in $T/out/NAME, return its status.
mkdir -p "$T/out"
run() { local n=$1; shift; set +e; "$@" >"$T/out/$n" 2>&1; local rc=$?; set -e; return $rc; }
has() { grep -qF -- "$2" "$T/out/$1" || { cat "$T/out/$1" >&2; die "$1: expected '$2'"; }; }

# --- stub plex.tv: /api/v2/user and /api/v2/resources, token from the header only
cat >"$T/plex.py" <<'PY'
import json, sys
from http.server import BaseHTTPRequestHandler, HTTPServer
port, token, other, owner, server = sys.argv[1:6]
users = {token: owner, other: "fedcba9876543210fedcba9876543210"}
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        uuid = users.get(self.headers.get("X-Plex-Token", ""))
        if uuid is None or "Plex-Token" in self.path or "X-Plex-Token" in self.path.lower():
            self.send_response(401); self.end_headers(); return
        if self.path == "/api/v2/user":
            body = {"uuid": uuid}
        elif self.path.startswith("/api/v2/resources"):
            body = [{"clientIdentifier": server, "owned": uuid == owner, "provides": "server"},
                    {"clientIdentifier": "player-1", "owned": True, "provides": "client,player"}]
        else:
            self.send_response(404); self.end_headers(); return
        data = json.dumps(body).encode()
        self.send_response(200); self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data))); self.end_headers(); self.wfile.write(data)
HTTPServer(("127.0.0.1", int(port)), H).serve_forever()
PY
python3 "$T/plex.py" "$PLEX_PORT" "$TOKEN" "$OTHER_TOKEN" "$OWNER_UUID" "$SERVER_ID" &
PIDS+=($!)

if [ "$SYSTEMD" = yes ]; then
  [ "$(id -u)" -eq 0 ] || die "--systemd needs root"
  [ -d /run/systemd/system ] || die "--systemd needs systemd as init"
  ETC=/etc/prexu-relay
  UNIT_DIR=/etc/systemd/system
  export RELAY_LOCAL=http://127.0.0.1:9847
  [ ! -e $UNIT_DIR/prexu-relay.service ] || die "prexu-relay is already installed here; use a throwaway machine"
  sha=$(sha256sum "$RELAY_BIN" | cut -d' ' -f1)
  # First install: dummy TMDb key on stdin, owner uuid given, no plex.tv call.
  run install env OWNER_PLEX_UUID=$OWNER_UUID "$HERE/install.sh" "$RELAY_BIN" "$sha" <<<"ci-dummy-tmdb-key" \
    || { cat "$T/out/install" >&2; die "install.sh failed"; }
  pass "install.sh installed the relay under systemd"
  relay_pid() { systemctl show -p MainPID --value prexu-relay; }
  journal() { journalctl -u prexu-relay -b -o cat --no-pager; }
  unit_props() { systemctl show prexu-relay; systemctl cat prexu-relay; }
else
  [ "$(id -u)" -ne 0 ] || die "temp-root mode is for an unprivileged user"
  ETC="$T/etc/prexu-relay"
  UNIT_DIR="$T/systemd"
  RELAY_PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1",0)); print(s.getsockname()[1])')
  export RELAY_LOCAL="http://127.0.0.1:$RELAY_PORT"
  export PREXU_RELAY_ETC="$ETC" PREXU_RELAY_SYSTEMD_DIR="$UNIT_DIR"
  mkdir -p "$ETC" "$UNIT_DIR/prexu-relay.service.d" "$T/bin"
  chmod 0700 "$ETC"
  cp "$HERE/../../prexu-relay.service" "$UNIT_DIR/prexu-relay.service"
  (umask 077; echo ci-dummy-tmdb-key >"$ETC/tmdb_api_key"; echo "PREXU_RELAY_OWNER_PLEX_UUID=$OWNER_UUID" >"$ETC/relay.env")
  # The unprivileged user plays root: id -u is 0, files it owns read as root's.
  REAL_UID=$(id -u)
  cat >"$T/bin/id" <<EOF
#!/bin/sh
[ "\$1" = -u ] && { echo 0; exit 0; }
exec /usr/bin/id "\$@"
EOF
  cat >"$T/bin/stat" <<EOF
#!/bin/sh
/usr/bin/stat "\$@" | sed -e 's/^$REAL_UID /0 /' -e 's/^$(id -un):$(id -gn) /root:root /'
EOF
  printf '#!/bin/sh\nexit 0\n' >"$T/bin/chown"
  printf '#!/bin/sh\nexit 0\n' >"$T/bin/systemd-analyze"
  printf '#!/bin/sh\ncat "%s/journal.log" 2>/dev/null\n' "$T" >"$T/bin/journalctl"
  cat >"$T/bin/systemctl" <<EOF
#!/usr/bin/env bash
# Fake systemctl for one unit: what the unit plus its drop-ins would do.
set -euo pipefail
T="$T"; UNIT_DIR="$UNIT_DIR"; BIN="$RELAY_BIN"; PORT="$RELAY_PORT"
confs() { cat "\$UNIT_DIR/prexu-relay.service"; cat "\$UNIT_DIR"/prexu-relay.service.d/*.conf 2>/dev/null || true; }
prop() { confs | sed -n "s/^\$1=//p" | tr '\n' ' ' | sed 's/ \$//'; }
case "\$1" in
  daemon-reload) ;;
  cat) confs ;;
  show)
    case "\$3" in
      LoadCredential) prop LoadCredential; echo ;;
      Environment) prop Environment; echo ;;
      InvocationID) echo ;;
      NeedDaemonReload) echo no ;;
      MainPID) cat "\$T/relay.pid" ;;
    esac ;;
  restart)
    [ -f "\$T/relay.pid" ] && { kill "\$(cat "\$T/relay.pid")" 2>/dev/null || true; sleep 0.3; }
    rm -rf "\$T/creds"; mkdir -m 0700 "\$T/creds"
    for spec in \$(prop LoadCredential); do
      cp "\${spec#*:}" "\$T/creds/\${spec%%:*}" || { echo "credential \${spec#*:} missing" >&2; exit 1; }
    done
    env_args=()
    for kv in \$(prop Environment); do env_args+=("\$kv"); done
    while IFS= read -r line; do env_args+=("\$line"); done < <(for f in \$(prop EnvironmentFile); do cat "\${f#-}"; done)
    : >"\$T/journal.log"
    env -i PATH="\$PATH" NO_COLOR=1 CREDENTIALS_DIRECTORY="\$T/creds" "\${env_args[@]}" \\
      "\$BIN" --host 127.0.0.1 --port "\$PORT" >>"\$T/journal.log" 2>&1 &
    echo \$! >"\$T/relay.pid" ;;
  *) echo "fake systemctl: \$*" >&2; exit 1 ;;
esac
EOF
  chmod +x "$T/bin"/*
  # A BASH_ENV that rewrites PATH would hide the fakes from child scripts.
  unset BASH_ENV
  export PATH="$T/bin:$PATH"
  # The friends-only relay that install.sh would leave running.
  cp "$HERE/prexu-relay.service.d/funnel.conf" "$UNIT_DIR/prexu-relay.service.d/"
  sed -i '/^ExecStart=/d' "$UNIT_DIR/prexu-relay.service.d/funnel.conf"
  sed -i "s#/etc/prexu-relay#$ETC#g" "$UNIT_DIR/prexu-relay.service" "$UNIT_DIR/prexu-relay.service.d/funnel.conf"
  systemctl restart prexu-relay
  for _ in $(seq 1 40); do curl -fsS --max-time 1 "$RELAY_LOCAL/health" >/dev/null 2>&1 && break; sleep 0.25; done
  relay_pid() { cat "$T/relay.pid"; }
  journal() { cat "$T/journal.log"; }
  unit_props() { systemctl cat prexu-relay; systemctl show -p Environment --value prexu-relay; }
fi

CRED="$ETC/owner_plex_token"
DROPIN="$UNIT_DIR/prexu-relay.service.d/server-token.conf"
serves() { curl -fsS --max-time 5 "$RELAY_LOCAL/server-auth?machine_id=$SERVER_ID"; }
token_file() { (umask 077; printf '%s\n' "$1" >"$T/tok"); chmod "${2:-0600}" "$T/tok"; }

# 1. Starts in account-token mode.
run check-before "$SCRIPT" --check || die "--check failed before enabling"
has check-before "server-token mode: off"
run health-before "$HEALTH" --local || { cat "$T/out/health-before" >&2; die "health-check failed before enabling"; }
has health-before "server-token mode: off"
pass "--check and health-check report off before enabling"

# 2. Refusals leave everything as it was.
run no-tty "$SCRIPT" </dev/null && die "enable without a terminal or --token-file succeeded"
has no-tty "use --token-file"
token_file "$TOKEN" 0644
run loose-file "$SCRIPT" --token-file "$T/tok" && die "a group/world-readable token file was accepted"
has loose-file "must be mode 0600 or 0400"
token_file "$OTHER_TOKEN"
run other-account "$SCRIPT" --token-file "$T/tok" && die "another account's token was accepted"
has other-account "another plex.tv account"
[ -f "$T/tok" ] || die "the token file was deleted although nothing was installed"
token_file "$TOKEN"
run bad-id "$SCRIPT" --token-file "$T/tok" --server-id not-owned-0000 && die "a server the account does not own was accepted"
[ ! -e "$CRED" ] && [ ! -e "$DROPIN" ] || die "a refused run left a credential or drop-in behind"
pass "refused: no terminal, loose file mode, another account, unowned server; nothing written"

# 3. Enable from a root-only file; the server id is found on plex.tv.
pid_before=$(relay_pid)
token_file "$TOKEN"
run enable "$SCRIPT" --token-file "$T/tok" || { cat "$T/out/enable" >&2; die "enable failed"; }
has enable "token installed: ${#TOKEN} characters, sha256 prefix $(printf '%s' "$TOKEN" | sha256sum | cut -c1-8)"
has enable "deleted $T/tok"
has enable "server-token mode: on"
[ ! -e "$T/tok" ] || die "the token file was not deleted"
[ "$(stat -c '%a' "$CRED")" = 600 ] || die "credential mode is $(stat -c '%a' "$CRED"), expected 600"
[ "$(tr -d '\n' <"$CRED")" = "$TOKEN" ] || die "credential holds something other than the token"
grep -qx "LoadCredential=owner_plex_token:$CRED" "$DROPIN" || die "drop-in lacks LoadCredential"
grep -qx "Environment=PREXU_RELAY_PLEX_SERVER_ID=$SERVER_ID" "$DROPIN" || die "drop-in lacks the server id"
[ "$(serves)" = '{"server_token_auth":true}' ] || die "/server-auth is not true after enabling"
[ "$(relay_pid)" != "$pid_before" ] || die "the relay was not restarted"
journal | grep -q "admitted by server token; operator token read from \$CREDENTIALS_DIRECTORY/owner_plex_token" \
  || die "the relay did not read the token from the credential"
pass "enabled: credential 0600, drop-in, relay reads \$CREDENTIALS_DIRECTORY/owner_plex_token, /server-auth true"

run check-on "$SCRIPT" --check || { cat "$T/out/check-on" >&2; die "--check failed when on"; }
has check-on "server-token mode: on"
has check-on "unit loads owner_plex_token: yes"
run health-on "$HEALTH" --local || { cat "$T/out/health-on" >&2; die "health-check failed when on"; }
has health-on "server-token mode: on"
has health-on "server-auth -> true for the configured server"
has health-on "journal: friends-only access"
pass "--check and health-check report on"

# 4. Idempotent: same token again from the terminal path's sibling, no restart.
pid_on=$(relay_pid)
token_file "$TOKEN" 0400
run again "$SCRIPT" --token-file "$T/tok" || { cat "$T/out/again" >&2; die "re-run failed"; }
has again "already on with this token and server; relay not restarted"
[ "$(relay_pid)" = "$pid_on" ] || die "a no-op re-run restarted the relay"
pass "re-run with the same token changes nothing and does not restart"

# 5. Rollback, twice.
run rollback "$SCRIPT" --rollback || { cat "$T/out/rollback" >&2; die "rollback failed"; }
has rollback "server-token mode: off"
[ ! -e "$CRED" ] && [ ! -e "$DROPIN" ] || die "rollback left the credential or drop-in"
[ "$(serves)" = '{"server_token_auth":false}' ] || die "/server-auth is not false after rollback"
run health-off "$HEALTH" --local || { cat "$T/out/health-off" >&2; die "health-check failed after rollback"; }
has health-off "server-token mode: off"
run rollback-again "$SCRIPT" --rollback || die "second rollback failed"
has rollback-again "already off; nothing changed"
pass "rollback restores account-token mode; a second rollback is a no-op"

# 6. The token appears nowhere it should not.
{
  cat "$T/out"/*
  journal
  unit_props
  cat "$ETC/relay.env"
  cat "$UNIT_DIR"/prexu-relay.service.d/* 2>/dev/null || true
} >"$T/scan" 2>&1
for secret in "$TOKEN" "$OTHER_TOKEN"; do
  if grep -qF -- "$secret" "$T/scan"; then die "a token appears in output, the journal, the unit or a config file"; fi
done
pass "no token in any output, the journal, the unit properties, relay.env or the drop-ins"

if [ "$SYSTEMD" = yes ]; then
  # Enable once more and look at the live process: no token in argv or environ.
  token_file "$TOKEN"
  run enable2 "$SCRIPT" --token-file "$T/tok" || { cat "$T/out/enable2" >&2; die "second enable failed"; }
  pid=$(relay_pid)
  if tr '\0' '\n' </proc/"$pid"/cmdline | grep -qF -- "$TOKEN" || tr '\0' '\n' </proc/"$pid"/environ | grep -qF -- "$TOKEN"; then
    die "the token is in the relay's argv or environment"
  fi
  systemctl cat prexu-relay | grep -qx "LoadCredential=owner_plex_token:$CRED" || die "systemd does not load owner_plex_token"
  journal | grep -q 'operator token read from \$CREDENTIALS_DIRECTORY/owner_plex_token' || die "the relay did not read the systemd credential"
  pass "systemd: relay argv and environment hold no token; LoadCredential carries it"
  run rollback2 "$SCRIPT" --rollback || die "second rollback failed"
fi
# Transcripts for the record; the scan above proved they hold no token.
for n in enable check-on health-on again rollback; do
  echo "----- $n"
  sed "s#$T#<tmp>#g" "$T/out/$n"
done
echo "all server-token deploy tests passed"
