# Server-suggested Watch Together relay

A Plex server owner can advertise their Watch Together relay to everyone they
share a library with. Prexu picks the address up on its own, so friends do not
have to type a relay URL. Nobody is forced to use it: each user can remove the
suggestion or replace it in **Settings → Connections**.

Status: implemented in the client (`src/services/relay-suggestion.ts`,
`src/services/storage/server.ts`) and the relay (`relay-server/src/server_users.rs`).
The live studio relay does not run server-token mode until the board deploys
it (see [Owner setup](#owner-setup), step 2).

## Owner setup

1. **Advertise the relay.** In Plex Web, open a library you share with your
   friends (for example *Movies*), create a collection named exactly `Prexu`
   and add any one item to it. Edit the collection and set its **Summary** to
   your relay address, for example:

   ```
   Prexu Watch Together relay: wss://relay.example.com/ws
   ```

   Put it in every library your friends can see if you share different
   libraries with different people: Prexu reads each library the user can
   see. Only the server owner and admins can edit a collection, and every user
   who can see the library can read it. If you hide the collection from Home
   or the library view, Prexu can still read it.

2. **Let the relay admit your library's users by server token.** Start the relay
   with both of these, in addition to `--owner-plex-uuid`:

   - `--plex-server-id <machineIdentifier>` (or `PREXU_RELAY_PLEX_SERVER_ID`):
     your server's id, shown at `http://<your server>:32400/identity`.
   - Your Plex token in the systemd credential `owner_plex_token`
     (`LoadCredential=owner_plex_token:/etc/prexu-relay/owner_plex_token`,
     root:root 0600), or `PREXU_RELAY_OWNER_PLEX_TOKEN` outside systemd.

   The startup log then says
   `Access: users of Plex server <id> admitted by server token`.
   `GET https://<relay>/server-auth?machine_id=<id>` answers
   `{"server_token_auth":true}`.

Prexu applies a suggestion only after step 2 is working. With step 1 alone, the
relay answers `false` (or an older relay does not have `/server-auth`) and the
advertisement is ignored.

## What a user sees

- On sign-in, or whenever Prexu reconnects to Watch Together (at most every
  10 minutes per server), Prexu reads the selected server's `Prexu` collection.
  If it holds a valid relay address and that relay confirms it serves this
  server, Prexu uses it and shows a short notice: *Using bd-server's Watch
  Together relay. Change it in Settings → Connections.*
- **Settings → Connections** shows the source (*Suggested by bd-server*,
  *Custom* or *Automatic*) and offers **Remove suggested relay**, **Use custom
  relay URL** (overwrite) and, after removal, **Use suggested relay**.
- Relay settings are per Plex server. One owner's suggestion never changes the
  relay used with another server.
- Order: a URL the user typed for this server, then the server's suggestion
  (unless removed), then today's automatic address (`ws://<plex host>:9847/ws`).
  A URL typed before this change (one device-wide setting) moves to the first
  server that reads it.
- A removed suggestion stays removed on later launches. If the owner advertises
  a different address, it is offered again. If the advertisement disappears,
  Prexu forgets it.

## Security note

**Which token reaches the relay now.** A relay the selected server suggested
receives only the **server-scoped access token** that plex.tv issued this user
for that one server: the `accessToken` of that server in
`plex.tv/api/v2/resources`. It never receives the user's plex.tv account token.
That applies to the WebSocket `auth` message, to an invite that carries the
same relay address, and to the relay's TMDb proxy (`X-Plex-Token`). The rule is
enforced in one function, `relayTokenFor`. It keys on the address the server
advertised, so it holds even if the user later types the same address or
removes the suggestion.

**Why that is safe.**

- *The token gives nothing new to the server owner.* A server token works only
  against the server it was issued for. That server belongs to the owner, who
  can already see everything the user does there. Measured on 2026-12-14 with
  the QA guest account against the Prexu QA Test Server: its server token got
  `401` from `plex.tv/api/v2/user`, `/api/v2/home/users` and
  `/api/servers/<id>`, and `422` from `/users/account.json`. The QA Test Server
  accepted it (`/library/sections` → `200`). A hostile owner who advertises
  their own relay therefore learns nothing from a friend's Prexu that they did
  not already hold.
- *Only the owner can advertise.* The address comes from a collection on the
  server the user selected. Shared users cannot edit collections. A suggestion
  is stored under that server's `machineIdentifier` and applies only to it.
- *The address is checked before anything is sent.* It must be `wss://` (a
  `ws://` address would send the token in clear text), at most 256 characters,
  a DNS name or IP address, with no user name or password, path `/ws`, and no
  query or fragment. (Debug builds alone also accept `ws://127.0.0.1/ws` or
  `ws://localhost/ws` with any port, so the real-app QA run can use a local relay
  without a trusted certificate (BAD-836). Release builds compile that
  exception to `return false`.) The relay must also answer
  `GET /server-auth?machine_id=<this server>` with `true` before Prexu uses
  it. That probe carries no token.
- *Relays the server did not suggest are unchanged.* A URL the user typed, and
  the automatic address, still receive the account token as before. The user
  chose those.

**What the relay holds.** To learn who holds a server token, the relay asks
`plex.tv/api/servers/<id>/shared_servers` with the **operator's own** Plex
token. That call lists the users the server is shared with, and their server
tokens. `plex.tv/api/users` supplies their avatars. This is new: before, the
relay held no Plex token. The token is:

- loaded from a systemd credential;
- used only for those two calls and `plex.tv/api/v2/user`;
- never logged, and never sent to clients. `ServerAuth`'s `Debug` output omits
  it.

The directory is cached for 60 s, so unsharing a library takes effect within
a minute. A failed refresh keeps the last good copy for up to an hour, waiting
10 s between retries, so a burst of unknown tokens cannot become a burst of
plex.tv calls.

**Changes from the proposed design.**

- The relay's owner is checked by machine id, not owner uuid. plex.tv gives
  the client the server owner's numeric account id, not the uuid the relay is
  configured with. Asking the relay whether it serves this `machineIdentifier`
  binds the suggestion to the exact server, and does not publish the server id
  to people who don't already know it.
- There is no one-time prompt. A relay that does not support server tokens is
  ignored, rather than offered with the account token. That is the safer
  choice, and the owner can enable server-token mode instead.
- There is no "copy my relay URL" helper. The client cannot yet tell the owner
  which public address their relay has; the owner types it once in step 1.

## Tests

- Relay: `cargo test --features test-mode --test server_token`, plus unit tests
  in `server_users.rs`.
- Client: `src/services/relay-suggestion.test.ts`, which covers:
  - `ws://`, credentials, query, path and length rejection;
  - a relay that refuses this server (mismatched owner);
  - unreachable relays.

  `src/services/storage/relay-servers.test.ts` covers:
  - priority, and a user override winning;
  - a removal that stays removed, and a changed address offered again;
  - per-server isolation and the legacy migration;
  - which token each relay receives.

  The settings panel and `useInvites` tests cover the UI and the connect call.
