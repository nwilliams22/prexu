# Relay configuration and remote access

Audited 2026-09-20 against `relay-server/src/main.rs`, `server.rs`, and
`src/services/storage/server.ts`. These are application configuration examples;
DNS, firewall, certificates, and service deployment depend on the actual host.

## Features and endpoints

Plex browsing and playback communicate with Plex. Watch Together needs the
relay WebSocket endpoint; TMDb search, TMDb-backed request search and the
optional TMDb extras on actor pages use the relay HTTP proxy. The relay reads
the TMDb key at startup from `$CREDENTIALS_DIRECTORY/tmdb_api_key` (a systemd
credential, see [Running the relay under systemd](#running-the-relay-under-systemd))
or, when that file does not exist, from `TMDB_API_KEY`; the server sends it as
a Bearer token. The key lives on the relay because anything shipped inside
the desktop app can be extracted from it.

Everything works without a relay except Watch Together, requests and pages for
titles that are not on the server. Actor pages are Plex-first: on-server
movies and shows come from the Plex server (`actor=` section filter plus hub
search), and the bio, photo, birth details and filmography come from Plex's
own metadata provider with the user's plex.tv token, the same service Plex
Web's person pages use (verified 2026-12-08):

| Request (`https://discover.provider.plex.tv`) | Used for |
| --- | --- |
| `/library/search?query=<name>&searchTypes=people&searchProviders=discover` | Person id (exact name match only) |
| `/library/people/<id>` | `summary`, `bornAt`, `diedAt`, `birthPlace`, `knownFor`, `thumb` |
| `/library/people/<id>/credits` | `CreditGroup[type=actor].Credit[]`: `role`, `Metadata.{ratingKey,title,type,year,thumb,imdbRatingCount}` |

A credit's `Metadata.ratingKey` is the id in a Plex-agent item's guid
(`plex://movie/<id>`), so credits are matched to server items by id before
title. TMDb fills only what Plex lacks. The client probes `/tmdb/status` once
and caches the answer (five minutes when available; 30 seconds, doubling to
ten minutes, when not), so a missing relay never produces an error page or a
request per screen.

| Endpoint | Purpose |
| --- | --- |
| `/ws` | Watch Together WebSocket |
| `/health` | Liveness only: returns `OK` (counts are logged at debug level) |
| `/tmdb/status` | Whether the TMDb key is configured (signed-in, admitted users only) |
| `/tmdb/*` | TMDb proxy routes used by the client |

**Who may connect.** Every `/ws` and `/tmdb/*` request needs a Plex token that
plex.tv accepts. With `--owner-plex-uuid` the relay is friends-only: the
operator, the operator's accepted Plex friends and Plex Home members. Anyone
else gets only `You're not authorized` (HTTP 401 / `auth_error`), identical for
a bad token and a non-friend. A host may invite only their own Plex friends.
Lookups are cached for five minutes. The operator's guide, with the
troubleshooting table, is [relay-server/README.md](../relay-server/README.md).

A browser-sent `Origin` on `/ws` and on the CORS-enabled TMDb routes must be one
of the Prexu webview origins (`tauri://localhost`, `http(s)://tauri.localhost`,
or the `tauri dev` origin `http://localhost:1420`); any other origin gets HTTP
403 on `/ws`. Requests without an `Origin` header (curl, probes) are allowed.
The list is `relay-server/src/origin.rs`.

TLS 1.2 and 1.3 are both accepted when the relay terminates TLS itself. It stays
1.2-capable until each client webview's TLS stack has been recorded against the
relay; WebKitGTK and WKWebView are not yet measured.

## Start the relay

The binary defaults to `--host 0.0.0.0 --port 8080`. Without TLS it refuses
to start on any non-loopback address (including that default) because Plex
tokens would cross the network in cleartext: pass `--tls-cert`/`--tls-key`, bind
to a loopback address such as `127.0.0.1`, or pass `--insecure-behind-proxy`
when a reverse proxy or tunnel terminates TLS in front of the relay. The desktop client's
fallback URL uses port **9847**, so explicitly align the port or configure a
client override. For a local-only development relay matching that fallback:

```bash
cargo build --manifest-path relay-server/Cargo.toml --locked --no-default-features \
  --bin prexu-relay --target-dir relay-server/target/production
./relay-server/target/production/debug/prexu-relay --host 127.0.0.1 --port 9847 \
  --public-url ws://localhost:9847/ws
curl http://127.0.0.1:9847/health
curl -i http://127.0.0.1:9847/tmdb/status   # 401 "You're not authorized" without a token
```

Reserve `relay-server/target/production` for production builds only. Do not run
`cargo test`, `cargo clippy --all-targets`, or builds with `test-mode` in that
directory. For an optimized binary add `--release` and launch
`relay-server/target/production/release/prexu-relay`.

The self development dependency enables `test-mode` for library integration
tests: arbitrary tokens become mock participant names. Cargo can overwrite the
ordinary `target/debug/prexu-relay` with a test-mode executable. Therefore
`--no-default-features` alone is not artifact isolation, and a healthy HTTP
endpoint does not prove real authentication. Test-mode executables refuse to
start; only the integration-test library may use mock authentication.

Before a production QA journey, send a WebSocket `auth` message with a deliberately
invalid `plex_token` and require `auth_error`, then verify the QA account receives
`auth_ok` with its Plex identity. Never accept an arbitrary token as a participant
name. Keep credentials and account data out of captured logs and evidence.
Record the binary hash and commit with the result. App acceptance remains a
separate real-client check.

For another machine to connect, bind the relay to the intended reachable
interface and allow the chosen port in that host's network policy.

The implemented TLS options are `--tls-cert` and `--tls-key`; both are required
together. The older `--cert` / `--key` examples were invalid.

```bash
prexu-relay --host 0.0.0.0 --port 9847 \
  --public-url wss://relay.example.com:9847/ws \
  --tls-cert /path/to/fullchain.pem \
  --tls-key /path/to/privkey.pem
```

The TLS listener uses rustls with the aws-lc-rs provider and accepts TLS 1.2
and 1.3. Clients that offer it negotiate the X25519MLKEM768 post-quantum hybrid
key exchange; others fall back to X25519 or the NIST curves.
`cargo test --test tls` in `relay-server` checks that handshake.

The service account must be able to read its certificate and private key.
The process loads them at startup; restart after replacing them. If a reverse
proxy or tunnel terminates TLS, the relay can listen on a loopback HTTP address
(or a non-loopback one with `--insecure-behind-proxy`);
the public endpoint must forward WebSocket upgrades and the HTTP routes above.
This guide does not assume a particular proxy provider or an existing firewall.

The relay limits clients that connect but stall (slow-loris). A TLS handshake
or HTTP request head must finish within 10 s, and the WebSocket auth message
must arrive within 10 s of the upgrade. Up to 1024 connections, and 32 from
one address, may be unauthenticated at once; more are closed immediately.
With `--insecure-behind-proxy`, or when the relay listens on a loopback
address, this TCP-level per-address cap is off because every client arrives
from the proxy's address; only the global cap applies there.
`cargo test --test slowloris` in `relay-server` checks these limits.

Per-client limits are applied per request after the HTTP head is read. Each
client is keyed by its address (IPv6 by its /64): at most 8 open `/ws`
connections, 30 `/ws` connection attempts per minute, and 30 TMDb requests per
minute. Over-limit requests get HTTP 429. When the TCP peer is loopback (a
local proxy or tunnel such as Tailscale Funnel) the key is the **last**
`X-Forwarded-For` entry, the one the proxy appended; the proxy must append the
real client address. From any other peer `X-Forwarded-For` is ignored and the
peer address is the key, so a remote client cannot choose its bucket. A
non-loopback proxy with `--insecure-behind-proxy` therefore puts all its
clients in one bucket; configure per-client limits in that proxy.
`Tailscale-Funnel-Request` is logged as a marker and never relaxes a limit.
Connection and rejection logs carry the same client key.
`cargo test --test client_limits` in `relay-server` checks these limits.

Every `/tmdb/*` route, `/tmdb/status` included, only serves admitted Plex
users: the client sends its Plex token in an `X-Plex-Token` header and the
relay checks it with plex.tv (and, on a friends-only relay, friendship), as it
does for the WebSocket `auth` message. A missing, rejected or non-friend token
gets `401 You're not authorized`. Further limits protect plex.tv and the
operator's TMDb quota:

| Limit | Value |
| --- | --- |
| Outbound HTTP (plex.tv, TMDb) | 5 s connect, 10 s total |
| Successful plex.tv lookup (identity, friends, Plex Home) reused for | 5 minutes (per token, 4096 tokens) |
| Open WebSocket re-checked on a friends-only relay | every minute |
| plex.tv validations (cache misses) per client key | 20 per minute, then `auth_error` / `429` |
| Upstream TMDb requests, all clients together | 600 per minute (cached responses do not count) |
| TMDb response cache | 10 minutes, 1024 entries |
| TMDb response size | 2 MiB; larger answers return `502` |
| Search `page` / `query` | `page` clamped to 1-500; `query` must be 1-200 characters |

`cargo test --test upstream_limits` in `relay-server` checks these.

## Running the relay under systemd

`relay-server/prexu-relay.service` is a hardened unit: a transient
`DynamicUser=` account (no shared `plex` user), loopback bind behind a
TLS-terminating proxy, no capabilities, a read-only filesystem, a
`@system-service` syscall filter without `@privileged`/`@resources`, and
memory/task/file limits. `systemd-analyze security --offline=true` rates it
**1.2 OK** (the previous unit rated 9.0 UNSAFE).

```bash
sudo install -m 0755 relay-server/target/production/release/prexu-relay /usr/local/bin/
sudo install -d -m 0700 /etc/prexu-relay
# Key only, no variable name. Typing it avoids shell history: read -rs, then printf.
sudo bash -c 'umask 077; read -rs KEY; printf "%s\n" "$KEY" > /etc/prexu-relay/tmdb_api_key'
sudo install -m 0644 relay-server/prexu-relay.service /etc/systemd/system/
sudoedit /etc/systemd/system/prexu-relay.service   # set RELAY.EXAMPLE
sudo systemctl daemon-reload && sudo systemctl enable --now prexu-relay
journalctl -u prexu-relay | grep 'TMDb proxy'      # "key read from $CREDENTIALS_DIRECTORY/tmdb_api_key"
```

`LoadCredential=tmdb_api_key:/etc/prexu-relay/tmdb_api_key` copies the
root-only file into a private directory that only the service can read, so the
key is never in the unit, the process environment, argv or `systemctl show`.
The relay reads `$CREDENTIALS_DIRECTORY/tmdb_api_key`, trims surrounding
whitespace, and refuses to start when that file exists but is empty, not
UTF-8, larger than 16 KiB or not a regular file. With no file it falls back to
`TMDB_API_KEY`; with neither, the TMDb proxy is disabled and `/tmdb/status`
answers `503` to admitted users. systemd fails the unit when a `LoadCredential=` source is
missing, so delete that line to run without TMDb.

For native TLS instead of a proxy, load the private key the same way and pass
its credential path, which systemd expands from `%d`:

```ini
LoadCredential=tls.key:/etc/prexu-relay/tls.key
ExecStart=/usr/local/bin/prexu-relay --host 0.0.0.0 --port 8443 --public-url wss://relay.example.com:8443/ws --tls-cert /etc/prexu-relay/tls.crt --tls-key %d/tls.key
```

`RestrictAddressFamilies=` allows `AF_INET`, `AF_INET6` and `AF_UNIX` (glibc
name lookup through nscd or systemd-resolved). glibc's `AF_NETLINK` probe for
`AI_ADDRCONFIG` is refused and it falls back to querying both address families.
`cargo test --test credentials` in `relay-server` checks the key resolution,
that the proxy sends the credential key upstream, and the unit's hardening
directives.

### bd-server behind Tailscale Funnel

The studio relay on bd-server is published through Tailscale Funnel on port
10000 (owner decision 2026-12-09); ports 443 and 8443 on that node are
tailnet-only serve entries and stay private. tailscaled terminates TLS with
its Let's Encrypt certificate and proxies to the relay on
`http://127.0.0.1:9847`. The bundle is `relay-server/deploy/bd-server/`:

| File | Purpose |
| --- | --- |
| `prexu-relay.service.d/funnel.conf` | Drop-in that replaces `ExecStart=`: `--host 127.0.0.1 --port 9847 --public-url wss://bd-server.tail9ac04f.ts.net:10000/ws`, no `--tls-*`, no `--insecure-behind-proxy`; and loads the mandatory `EnvironmentFile=/etc/prexu-relay/relay.env` (friends-only owner uuid). Hardening and the TMDb credential stay in the base unit. |
| `install.sh` | Run as root with the release binary and its sha256. Checks the hash and that 9847 is free, installs the binary, base unit and drop-in. On first install only it prompts (hidden input) for the TMDb key and for the operator's Plex token, which it uses once to look up the owner uuid and discards; both files are root-only 0600 and upgrades keep them without prompting. Enables and starts the service, runs the local health check and prints the Funnel command. It never runs `tailscale`. |
| `health-check.sh` | No credentials. Local `/health`, `/tmdb/status` refusing a tokenless request with `401 You're not authorized`, and `/ws`; as root also the journal (TMDb key loaded, `Access: friends-only`); then, without `--local`, the public URL: certificate-verified `/health`, the same 401 on `/tmdb/status`, a `101` WebSocket upgrade with the app origin, and the negotiated TLS 1.3 group (expects `X25519MLKEM768`). |

```bash
cargo build --manifest-path relay-server/Cargo.toml --locked --release --no-default-features \
  --bin prexu-relay --target-dir relay-server/target/production
sha256sum relay-server/target/production/release/prexu-relay
sudo relay-server/deploy/bd-server/install.sh relay-server/target/production/release/prexu-relay <sha256>
sudo tailscale funnel --bg --https=10000 http://127.0.0.1:9847   # once; needs the funnel nodeAttr
tailscale funnel status
relay-server/deploy/bd-server/health-check.sh
```

The unit is enabled for `multi-user.target` and `tailscale funnel --bg`
persists in tailscaled, so both come back after the weekly reboot. Every Funnel
connection reaches the relay from 127.0.0.1, so per-client limits use the
`X-Forwarded-For` entry tailscaled appends (see the limits above).

Clients set the Relay Server URL to `wss://bd-server.tail9ac04f.ts.net:10000/ws`.

Deployed on 2026-12-10 from `8c9ab53` (binary sha256 `7b3135922ffb…9cff`).
The owner side ran `install.sh` and the Funnel command; `health-check.sh`
against the public URL passed with TLS 1.3 group `X25519MLKEM768`. Acceptance
from the Linux app (commit `643fb32`, QA accounts and QA server only) used the
`lobby.mjs` deployed-relay mode and the details/screens journeys through
`relay-cors-proxy.mjs https://…` (see `scripts/real-journeys/README.md`).
An agent host whose LAN resolver returns the tailnet address for this name
cannot reach it without tailscale; resolve the public Funnel address instead.

## Desktop configuration

In Settings, set the Relay Server URL to the address clients can actually reach:

| Deployment | Example |
| --- | --- |
| Local development | `ws://localhost:9847/ws` |
| Existing private network | `ws://relay-private-host:9847/ws` |
| Relay serving TLS directly | `wss://relay.example.com:9847/ws` |
| TLS reverse proxy on port 443 | `wss://relay.example.com/ws` |
| bd-server via Tailscale Funnel | `wss://bd-server.tail9ac04f.ts.net:10000/ws` |

URL priority is manual override, then a URL derived from the Plex server URI,
then `ws://localhost:9847/ws`. Auto-derivation uses the Plex host, port 9847,
and `ws://`; it does not discover a public relay or configure TLS. TMDb derives
its HTTP base from this URL (`ws`→`http`, `wss`→`https`, trailing `/ws` removed).

Validate health and TMDb status from the client network, then exercise a real
Watch Together session. A successful HTTP health response alone does not verify
WebSocket forwarding or synchronization.

## Invitation trust and limits

Set `--public-url` to the WebSocket endpoint all recipients should use. It must
be `ws://host[:port]/ws` or `wss://host[:port]/ws`, without credentials, query,
or fragment. For TLS termination at a proxy, advertise the public `wss://`
endpoint even if the relay's own listener uses HTTP. The value is operator
configuration; it is never taken from an invite or a request Host header.

**Deployment change:** without `--public-url`, invitations are disabled and
return a session error. Authentication, session operations and TMDb proxying
remain available. Existing service units must add this argument to enable
invites; the example unit leaves it unset until an operator supplies a real URL.

The relay derives sender identity from Plex authentication and media metadata
from the session, and checks that the sender belongs to that session and that
the target is on the sender's own Plex friends list or in their Plex Home
(looked up with the sender's token, not taken from the client). Older
clients can still send the legacy invite fields, but those fields are ignored.

Offline invites expire after ten minutes and deduplicate by recipient, session
and sender. Limits are 20 per recipient, 100 per sender, and 10,000 total;
serialized metadata is limited to 8 KiB per invite and targets to 256 bytes.
Quota checking, insertion, delivery removal, and expiry share one locked store.
Idle WebSockets are disconnected after 90 seconds without an inbound frame;
server-generated keepalives do not extend that deadline.

TMDb external-ID lookup accepts only `tt` or `nm` followed by ASCII digits.
Invalid identifiers return HTTP 400 before an upstream request. TMDb routes
are authenticated as described above and have the per-client and global
upstream limits in the table above.

These protections implement `prexu-9f4s.4` in the source tree; they take effect
when the updated relay is deployed. Remaining review work includes client
socket churn (`9f4s.3`) and relay connection/session lifecycle (`9f4s.5`).
