# Scroll position on page entry

Applies to every page that uses `src/hooks/useScrollRestoration.ts`: library
sections, Home, item details, Collections, Collection detail, Playlists, Playlist detail,
Actor, Watch history and Search results.

## Behaviour

| How the page is entered | Result |
| --- | --- |
| **Back / Forward** inside a session (e.g. library → details → Back) | Returns to the saved position. Library grids put the same item back at the top of the window (see below). |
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

### Row and column count are re-derived on every frame

The grid's column count can change after the first render. The A–Z gutter
appears once the section loads and narrows a 5-column grid to 4. An open
expansion panel also adds a row. So the target row for the saved item is
worked out again on every frame of the restore (`rowIndexForItem`), not once
when it starts. If the item's cell is not mounted during the hold, the grid
aims at its current row again and does not count that frame as held (up to
about 2 s). The row height comes from the measured card-row height (BAD-668),
so the first jump already lands close. Before this, a saved item 304 landed
on item 240: row 60 was correct at 5 columns but not at 4. The alphabet jump
(`scrollToIndex`) uses the same live row lookup.

## Tests

- Unit: `src/hooks/useScrollRestoration.test.ts`. PUSH starts at the top,
  POP restores by anchor, saving keeps the anchor, a pending restore is not
  overwritten, and startup clearing removes only scroll keys.
- Chromium E2E: `e2e/scroll-restoration.spec.ts`, a 400-item section served
  page by page, at 800x600, 1024x700, 1280x800 and 1920x1080. It checks that
  sidebar entry and a reload start at the top. The sidebar step is skipped at
  800x600, where no sidebar is visible. The Back test checks the same top item
  index and `ratingKey`, within 2 px of the saved offset.
- Unit: `rowIndexForItem` in `src/components/VirtualizedLibraryGrid.test.tsx`
  (a column count change and an expansion row).
- Real app: `PREXU_JOURNEY_SCROLL_RESTORE=1` in `scripts/real-journeys`
  (see its README) against the QA server's "Prexu QA Grid" section.
