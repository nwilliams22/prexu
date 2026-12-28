# Watchlist

The Plex watchlist belongs to the signed-in plex.tv account, not to a server.
It holds movies and whole shows only.

## Behaviour

- **Watchlist** in the navigation rail lists every title, with filters by type
  and by whether the selected server has it, and three sort orders. The filters
  live in the URL, so Back returns to the same view. Titles above a profile's
  maximum content rating are left out.
- Titles the server has carry an **On Server** badge and open their normal
  details page. The rest open the Discover page, where they can be requested.
- Add and remove are on movie, show, season and episode details pages, on the
  Discover page, on posters (bookmark, top left, on hover or keyboard focus)
  and in the right-click menu. Seasons and episodes act on their show.
- A button changes only after Plex accepts the change. Nothing is drawn until
  the list has loaded, because until then the button could not say which way it
  goes.
- No button is offered for items without a `plex://movie/` or `plex://show/`
  guid: personal media, unmatched items, legacy-agent libraries, and Discover
  pages opened by TMDb id. Playlists, watch history and collection pages offer
  the menu entry but no poster bookmark.

## How it works

| Part | File |
| --- | --- |
| Requests and guid mapping | `src/services/plex-watchlist.ts` |
| Shared state | `src/services/watchlist-store.ts`, fed by `src/components/WatchlistSync.tsx` |
| Which titles the server has | `src/hooks/useServerMatches.ts`, `src/services/plex-library/guid.ts` |
| Page | `src/pages/Watchlist.tsx` |
| Buttons | `src/components/WatchlistButton.tsx` |

Requests go to `https://discover.provider.plex.tv` with the account token:

- `GET /library/sections/watchlist/all`
- `PUT /actions/addToWatchlist?ratingKey=<id>`
- `PUT /actions/removeFromWatchlist?ratingKey=<id>`

Plex does not document these. They were taken from python-plexapi and can
change. A refusal here never signs the user out.

The list loads about 1.5 s after launch, again when the page opens if it is
older than 30 s, and once a minute after a failure. A change made in Prexu
outranks what Plex returns for two minutes, since Plex's answer may lag.

Availability is one `GET /library/all?guid=…` per title on the selected server,
six at a time, reused for a minute. The returned guid is checked again, so a
server that ignored the filter cannot produce a false match.

## Verification status

Automated tests use mocked Plex responses: `src/services/plex-watchlist.test.ts`,
`src/services/watchlist-store.test.ts` and `e2e/watchlist.spec.ts` (Chromium and
WebKit). The owner confirmed the watchlist working with their own account in the
macOS test build `test-20261228-a80b88a` on 2026-12-28.

Still unconfirmed: whether managed Home users may use a watchlist, and how a
list of more than 100 titles pages.
