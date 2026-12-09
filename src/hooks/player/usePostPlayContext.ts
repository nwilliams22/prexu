/**
 * Side-panel data for the split post-play screen (BAD-665, A · Cinema).
 *
 * The left half of post-play is the next item itself (usePostPlay already
 * fetches its full metadata). The right half shows:
 *   - the next episode's season, with watched state ("Season N");
 *   - the show summary ("About the show");
 *   - related titles ("Because you watched <show>").
 *
 * Everything here is best-effort: post-play renders at once from the queue
 * item, and each part of the panel appears when its request lands. A failed
 * request only hides that part.
 */

import { useEffect, useState } from "react";
import type { PlexEpisode, PlexMediaItem, PlexShow } from "../../types/library";
import {
  getItemChildren,
  getItemMetadata,
  getRelatedItems,
} from "../../services/plex-library";
import { logger } from "../../services/logger";

/** Most related titles the panel shows (two rows of three, three columns on ultrawide). */
export const POSTPLAY_RELATED_MAX = 9;

export interface PostPlayContext {
  /** Season number of the next episode, when known. */
  seasonNumber: number | null;
  /** Every episode in the next episode's season, in order. */
  seasonEpisodes: PlexEpisode[] | null;
  /** Show (episodes) or the movie itself; used for "About the show". */
  show: PlexShow | null;
  /** Titles related to the show (episodes) or to the movie. */
  related: PlexMediaItem[] | null;
  /** Title used in "Because you watched …". */
  relatedFor: string | null;
}

const EMPTY: PostPlayContext = {
  seasonNumber: null,
  seasonEpisodes: null,
  show: null,
  related: null,
  relatedFor: null,
};

function isEpisode(item: PlexMediaItem | PlexEpisode): item is PlexEpisode {
  return item.type === "episode" && "parentRatingKey" in item;
}

export function usePostPlayContext(
  server: { uri: string; accessToken: string } | null | undefined,
  detail: PlexEpisode | PlexMediaItem | null,
): PostPlayContext {
  const [ctx, setCtx] = useState<PostPlayContext>(EMPTY);

  const serverUri = server?.uri;
  const token = server?.accessToken;
  const detailKey = detail?.ratingKey ?? null;

  useEffect(() => {
    setCtx(EMPTY);
    if (!serverUri || !token || !detail) return;
    const controller = new AbortController();
    const { signal } = controller;
    const merge = (part: Partial<PostPlayContext>) => {
      if (!signal.aborted) setCtx((prev) => ({ ...prev, ...part }));
    };
    const fail = (what: string) => (err: unknown) => {
      if (signal.aborted) return;
      logger.warn("postplay", `side panel ${what} fetch failed`, String(err));
    };

    if (isEpisode(detail)) {
      merge({
        seasonNumber: detail.parentIndex ?? null,
        relatedFor: detail.grandparentTitle || null,
      });
      if (detail.parentRatingKey) {
        getItemChildren<PlexEpisode>(serverUri, token, detail.parentRatingKey, signal)
          .then((eps) => merge({ seasonEpisodes: eps }))
          .catch(fail("season"));
      }
      if (detail.grandparentRatingKey) {
        getItemMetadata<PlexShow>(serverUri, token, detail.grandparentRatingKey)
          .then((show) => merge({ show }))
          .catch(fail("show"));
        getRelatedItems(serverUri, token, detail.grandparentRatingKey, "show", signal)
          .then((items) => merge({ related: items.slice(0, POSTPLAY_RELATED_MAX) }))
          .catch(fail("related"));
      }
    } else {
      merge({ relatedFor: detail.title || null });
      getRelatedItems(serverUri, token, detail.ratingKey, detail.type, signal)
        .then((items) => merge({ related: items.slice(0, POSTPLAY_RELATED_MAX) }))
        .catch(fail("related"));
    }
    logger.debug("postplay", "side panel fetch start", {
      ratingKey: detail.ratingKey,
      type: detail.type,
    });
    return () => controller.abort();
    // detailKey identifies the item; the object itself changes identity on refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverUri, token, detailKey]);

  return ctx;
}
