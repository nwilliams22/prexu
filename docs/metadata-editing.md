# Metadata editing

`src/components/EditMetadataDialog.tsx` edits a movie, show, season or episode.
It opens from the pencil on Home and library posters, **Edit** on the details
page, and the context menu, for users with `activeUser.isAdmin`. Plex itself
enforces who may edit; a refusal is shown in the dialog.

- Nothing is sent until **Save Changes**, and then only what changed.
- Changing a field or artwork locks it, as Plex's editor does. Locks can also
  be toggled on their own.
- Save order is artwork, then fields/tags/locks, then settings. A step that
  succeeded is not repeated when a failed save is retried.
- After a save, cached shelves, libraries and details are dropped, and the
  edited card or page is updated in place.

Requests live in `src/services/plex-metadata-edit.ts`. Plex documents little of
this API, so they follow python-plexapi's `mixins/`.

## Verification status

Automated tests use a mocked Plex API: `src/services/plex-metadata-edit.test.ts`
and `e2e/edit-metadata.spec.ts` (Chromium and WebKit). The owner confirmed the
editor working in the macOS test build `test-20261226-f0e9966` on 2026-12-26.

It is still unconfirmed which value Plex Web's single "Rating" field maps to;
Prexu offers critic and audience ratings separately.
