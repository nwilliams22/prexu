# Scroll position on page entry

Applies to every page that uses `src/hooks/useScrollRestoration.ts`: library
sections, Home, Collections, Collection detail, Playlists, Playlist detail,
Actor, Watch history and Search results.

## Behaviour

| How the page is entered | Result |
| --- | --- |
| **Back / Forward** inside a session (e.g. library → details → Back) | Returns to the saved position. Library grids aim for the same item at the top of the window; **not yet exact** on sections that load in pages (see "Known gap"). |
| **Fresh entry**: sidebar or bottom-bar click, switching libraries, any in-app link | Starts at the top. The old saved position for that page is discarded. |
| **App launch**, relaunch after a crash, or a webview reload | Starts at the top. All saved positions are cleared at startup (`clearSavedScrollPositions()` in `src/main.tsx`). |

This is the common media-app convention: Back is a return trip, so it
restores. Any other entry is a new visit, so it starts at the top.

## How library grids restore accurately

The library grid is virtualised. Rows that have not been on screen use an
**estimated** height until they are measured. A saved pixel offset (`6000px`)
therefore lands a different distance into the list once the real rows
measure. In the E2E journey the same top item sits at about `2000px`
after a real restore, so a raw `6000px` offset would put it about 4000 px
too low. That is the "reopened lower than where I was" report (BAD-638).

So a library page saves an **item anchor**: the index of the first item in
the top visible row, its stable key (`ratingKey`) for diagnostics, and how
many px of it sit above the window top. On Back, the grid scrolls to that row
(`restoreAnchor` on `LibraryGridHandle`) and then corrects against the item's
**measured** DOM position. It holds that position for about 30 frames while
nearby rows finish measuring, and lets go as soon as the user scrolls, taps or
presses a key. The pixel offset is kept as a fallback for when the header is
still on screen (nothing estimated sits above the window).

Saved positions live in `sessionStorage` under `prexu_scroll_<pathname>` as
JSON `{ top, anchor? }`. A position is not overwritten while a restore is
still pending (for example React StrictMode's simulated remount, or leaving
the page before the restore lands).

## Known gap (BAD-638, open)

On a large section the grid fetches pages for the visible range. On Back the
anchor is applied before the landing rows have loaded and been measured, so
the view still ends up about 10 rows past the saved item (paged E2E mock and
the real desktop app on the QA server's "Prexu QA Grid" section). Small
sections that render without virtualisation restore exactly. A first attempt
to hold the anchor until the rows load (`b69e6f7`) was reverted (`27ac5d0`).

## Tests

- Unit: `src/hooks/useScrollRestoration.test.ts`. PUSH starts at the top,
  POP restores by anchor, saving keeps the anchor, a pending restore is not
  overwritten, and startup clearing removes only scroll keys.
- Chromium E2E: `e2e/scroll-restoration.spec.ts`, a 400-item section served
  page by page, at 800x600, 1024x700, 1280x800 and 1920x1080. It checks that
  sidebar entry and a reload start at the top. The sidebar step is skipped at
  800x600, where no sidebar is visible. The Back test (same top item, within
  2 px of the saved offset) is `test.fixme` until the known gap is fixed.
