# Prexu relay

A small Rust/Axum service that Prexu desktop clients connect to for **Watch
Together** (WebSocket `/ws`) and for **TMDb lookups** (`/tmdb/*`, a proxy that
keeps the TMDb key on the server). Plex browsing and playback never go through
it.

This file is the operator's guide. The protocol is in [PROTOCOL.md](PROTOCOL.md);
limits, TLS, client configuration and invitation rules are in
[docs/remote-access-setup.md](../docs/remote-access-setup.md).

## Who can use your relay

Every request needs a Plex sign-in: the client sends the user's Plex token in
the WebSocket `auth` message or in an `X-Plex-Token` header, and the relay
checks it with plex.tv.

**Friends-only (recommended).** Start the relay with your own plex.tv account
uuid — `--owner-plex-uuid <uuid>` or `PREXU_RELAY_OWNER_PLEX_UUID=<uuid>` — and
it admits only:

| Account | Admitted |
| --- | --- |
| You (the operator) | Always |
| Your accepted Plex friends | Yes |
| Members of your Plex Home, including managed users | Yes |
| Pending friend requests (either direction) | No, until accepted |
| Any other Plex account | No |

This applies to `/ws` and every `/tmdb/*` route, `/tmdb/status` included. It
works for anyone who self-hosts a relay: each relay reads *its own operator's*
friends. Without an owner the relay admits any valid Plex account and logs a
warning at startup; the startup log says which mode is active:

```
Access: friends-only (operator account, its Plex friends and Plex Home)
Access: open to any valid Plex account; set --owner-plex-uuid ...
```

The relay **does not need your Plex token**. It looks friendship up with the
connecting user's own token: Plex friendship is mutual, so your uuid appears in
a friend's own friends list (`community.plex.tv` `allFriendsV2`), and your Home
members see you in their Home (`plex.tv/api/v2/home/users`).

**Find your uuid** — the `uuid` field of your plex.tv account, 16 hex digits.
The bd-server installer looks it up for you. By hand, with a token you already
have (Plex's support article "Finding an authentication token / X-Plex-Token"
shows where to get one), without putting it on the command line:

```bash
read -rs T; printf 'X-Plex-Token: %s\n' "$T" | curl -fsS -H @- -H 'Accept: application/json' \
  -H 'X-Plex-Client-Identifier: prexu-relay-setup' https://plex.tv/api/v2/user \
  | python3 -c 'import json,sys; print(json.load(sys.stdin)["uuid"])'; unset T
```

**Library users by server token (optional).** With `--plex-server-id
<machineIdentifier>` (`PREXU_RELAY_PLEX_SERVER_ID`) and your Plex token in the
`owner_plex_token` credential (`PREXU_RELAY_OWNER_PLEX_TOKEN` outside systemd),
the relay also admits everyone your Plex server is shared with, by the
**server-scoped** token plex.tv issued them for that server, never their
account token. It maps those tokens to users with
`plex.tv/api/servers/<id>/shared_servers`, using your token (cached for 60 s).
This is the one mode in which the relay holds your Plex token. Library users may
invite each other, and you may invite them. `GET /server-auth?machine_id=<id>`
answers `{"server_token_auth": true}` only for that server. Prexu clients use it
before applying a relay the server advertises. See
[docs/watch-together-relay-suggestion.md](../docs/watch-together-relay-suggestion.md).
On systemd, add a drop-in with
`LoadCredential=owner_plex_token:/etc/prexu-relay/owner_plex_token` and
`Environment=PREXU_RELAY_PLEX_SERVER_ID=<id>`. On bd-server,
`deploy/bd-server/server-token.sh` does both (below).

**Hosts invite only their own friends.** On every relay, friends-only or not,
an invite is delivered only when the target is on the *host's* Plex friends
list or in the host's Plex Home, checked with the host's token. Otherwise the
host gets `You can only invite people on your Plex friends list`.

### What a refused user sees

Exactly one thing: **`You're not authorized`** — WebSocket `auth_error` with
that reason, or HTTP `401` with that body on `/tmdb/*`. It is the same for no
token, an invalid or expired token, an account that is not your friend, and
plex.tv being unreachable, so a stranger cannot tell whether your relay is
friends-only, or whose it is. Rate limits stay distinct (`429` / `Too many
authentication attempts`). The Prexu app shows the text as sent and stops
retrying until the user reconnects.

### How fast changes apply (cache TTL)

Each token's plex.tv lookup (identity, friends, Home) is cached for **5
minutes**, bounded to 4096 tokens. Failed lookups are never cached.

- **Unfriend someone:** their next connection or TMDb request is refused at
  most 5 minutes later. An open Watch Together connection is re-checked every
  minute and closed with `You're not authorized`, so at most **6 minutes**.
- **Accept a new friend:** they can connect within 5 minutes; usually at once,
  because a refused account has no cached entry.
- If plex.tv is down, new users are refused (fail closed); connected users are
  not kicked for an outage, only for a definite "not authorized".

## Troubleshooting (operator)

Refusals are logged at `info` with a reason category only — never the token,
the username or the uuid:

```bash
journalctl -u prexu-relay -b | grep -E 'Access:|\[relay:auth\] rejected|\[relay:invite\]'
```

| `reason=` | Meaning | What to check |
| --- | --- | --- |
| `missing_token` | Request had no Plex token | Old client, or a probe such as `health-check.sh` (expected) |
| `invalid_token` | plex.tv rejected the token | The user should sign out of Prexu and back in |
| `not_friend` | Valid Plex account, not you, a friend or a Home member | Friend request still pending? Accepted in the last 5 minutes? Right uuid in `relay.env`? |
| `lookup_failed` | plex.tv or community.plex.tv unreachable or answered oddly | Outbound HTTPS from the relay host; `WARN [relay:auth]` lines nearby name the failing lookup |

`[relay:invite] rejected: not_friend` means a host tried to invite someone not
on their own friends list.

- **Everyone is refused, including friends:** check the startup `Access:` line
  and that the uuid in `/etc/prexu-relay/relay.env` is yours (the operator is
  always admitted, so if *you* are refused the uuid is wrong or plex.tv is
  unreachable).
- **A friend is refused:** have them open plex.tv friends and confirm the
  friendship shows as accepted on their side, then wait up to 5 minutes.
- **The relay is open to everyone:** the startup line says `open to any valid
  Plex account`; the owner setting is missing.

## Run it

```bash
cargo build --manifest-path relay-server/Cargo.toml --locked --release --no-default-features \
  --bin prexu-relay --target-dir relay-server/target/production
relay-server/target/production/release/prexu-relay --host 127.0.0.1 --port 9847 \
  --public-url wss://relay.example.com/ws --owner-plex-uuid <your uuid>
```

| Option | Purpose |
| --- | --- |
| `--host`, `--port` | Bind address. Without TLS it must be loopback unless `--insecure-behind-proxy`. |
| `--public-url` | `ws(s)://host[:port]/ws` advertised in invitations; invitations are off without it. |
| `--tls-cert`, `--tls-key` | Terminate TLS in the relay instead of a proxy. |
| `--owner-plex-uuid` / `PREXU_RELAY_OWNER_PLEX_UUID` | Friends-only access, above. Unset means open access; set but empty or invalid stops the relay at startup. |
| `--plex-server-id` / `PREXU_RELAY_PLEX_SERVER_ID` + `$CREDENTIALS_DIRECTORY/owner_plex_token` or `PREXU_RELAY_OWNER_PLEX_TOKEN` | Admit your server's users by server token, above. Needs `--owner-plex-uuid`; a missing token stops the relay at startup. |
| `$CREDENTIALS_DIRECTORY/tmdb_api_key` or `TMDB_API_KEY` | TMDb read access token; without it `/tmdb/*` answers `503` to admitted users. |

`relay-server/prexu-relay.service` is a hardened systemd unit
(`DynamicUser=`, no capabilities, `LoadCredential=` for the TMDb key). Put the
owner in a root-owned 0600 file and load it with
`EnvironmentFile=/etc/prexu-relay/relay.env`.

## bd-server deployment (Tailscale Funnel :10000)

The studio relay runs on bd-server behind **Tailscale Funnel on port 10000**:
tailscaled terminates TLS for `https://bd-server.tail9ac04f.ts.net:10000` and
proxies to the relay on `http://127.0.0.1:9847`. Clients use
`wss://bd-server.tail9ac04f.ts.net:10000/ws`. Ports 443 and 8443 on that node
are tailnet-only and unrelated.

Files in `deploy/bd-server/`:

| File | Purpose |
| --- | --- |
| `prexu-relay.service.d/funnel.conf` | Drop-in: loopback `ExecStart=` with the Funnel `--public-url`, and a **mandatory** `EnvironmentFile=/etc/prexu-relay/relay.env` so the unit cannot start open to every Plex account. |
| `install.sh` | Root. Verifies the binary's sha256, installs binary, unit and drop-in, starts the service and runs the local health check. **First install** asks (hidden input) for the TMDb key → `/etc/prexu-relay/tmdb_api_key`, and for your Plex token, used once to look up your uuid and then discarded → `/etc/prexu-relay/relay.env` (`OWNER_PLEX_UUID=<uuid>` skips that prompt). **Upgrades** keep both files and ask nothing. Never runs `tailscale`. |
| `health-check.sh` | No root, no credentials. `/health` → `OK`; `/tmdb/status` without a token → `401 You're not authorized`; `/ws` refuses a plain GET; then the public Funnel URL: verified certificate, the same 401, a `101` WebSocket upgrade, TLS group `X25519MLKEM768`. Run as root it also reads the journal of the current run: TMDb key loaded and `Access: friends-only`. Reports `server-token mode: on/off`; when the unit sets `PREXU_RELAY_PLEX_SERVER_ID`, `/server-auth` must answer `true` for it on loopback and through Funnel. Prints no token and no server id. |
| `server-token.sh` | Root. Turns server-token mode on: reads your Plex token with hidden input (or from a root-only `--token-file`, deleted afterwards), checks with plex.tv that it is the `relay.env` owner's and that the account owns the server, installs it as `/etc/prexu-relay/owner_plex_token` (root 0600, `LoadCredential=`) and writes the `server-token.conf` drop-in with `PREXU_RELAY_PLEX_SERVER_ID`. Prints only the token's length and sha256 prefix. A re-run that changes nothing does not restart. `--check` prints `server-token mode: on/off/incomplete`; `--rollback` removes both and restarts in account-token mode. Runbook: [docs/watch-together-relay-suggestion.md](../docs/watch-together-relay-suggestion.md#bd-server-runbook). |
| `test-server-token.sh` | Tests `server-token.sh` and `health-check.sh` against a real relay binary and a stub plex.tv: in a temp root with a fake `systemctl` (no root), or `--systemd` under real systemd on a throwaway machine (CI). Never on bd-server. |

Secrets on the host, both root:root 0600 in the 0700 directory
`/etc/prexu-relay/`:

- `tmdb_api_key` — loaded with `LoadCredential=`, so the key never appears in
  the unit, the environment, argv or `systemctl show`.
- `relay.env` — `PREXU_RELAY_OWNER_PLEX_UUID=<uuid>`; an account id, not a
  token, kept out of the repository.
- `owner_plex_token` — only in server-token mode (`server-token.sh`): your
  Plex token, loaded with `LoadCredential=` like the TMDb key.

Install or upgrade:

```bash
cargo build --manifest-path relay-server/Cargo.toml --locked --release --no-default-features \
  --bin prexu-relay --target-dir relay-server/target/production
sha256sum relay-server/target/production/release/prexu-relay
sudo relay-server/deploy/bd-server/install.sh relay-server/target/production/release/prexu-relay <sha256>
sudo tailscale funnel --bg --https=10000 http://127.0.0.1:9847   # first install only
sudo relay-server/deploy/bd-server/health-check.sh                # root: includes the journal checks
```

The unit is enabled for `multi-user.target` and `tailscale funnel --bg`
persists, so both return after the weekly Sunday restart.

## Tests

```bash
cd relay-server
cargo test --locked                      # unit + integration (mock plex.tv)
cargo test --locked --test friends_only  # friends-only admission, TTL, invites
cargo clippy --locked --all-targets -- -D warnings
cargo build --locked --release --no-default-features --bin prexu-relay --target-dir target/production
deploy/bd-server/test-server-token.sh target/production/release/prexu-relay   # deploy scripts, temp root
```

Integration tests build with the `test-mode` feature, where a token is its own
username unless a test points the relay at a stub plex.tv
(`PlexEndpoints::at`); `tests/friends_only.rs` does that. A `test-mode` binary
refuses to start, so build production binaries in their own target directory as
above.
