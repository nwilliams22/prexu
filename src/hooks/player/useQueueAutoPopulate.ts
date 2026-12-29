import { useEffect, useRef } from "react";
import { useQueue } from "../../contexts/QueueContext";
import { getItemMetadata } from "../../services/plex-library";
import { getItemChildren } from "../../services/plex-library/detail";
import type { PlexEpisode, PlexSeason } from "../../types/library";
import type { QueueItem } from "../../types/queue";
import { episodeToQueueItem } from "../../utils/episode-queue-item";
import { logger } from "../../services/logger";

/**
 * Queue items for the season after the one `ep` is in; empty when there is
 * none. Best-effort: on a failed fetch the queue simply ends at the finale,
 * and the player falls back to Plex's next episode (useEpisodeNavigation).
 */
async function fetchNextSeasonItems(
  serverUri: string,
  serverToken: string,
  ep: PlexEpisode,
): Promise<QueueItem[]> {
  try {
    const seasons = await getItemChildren<PlexSeason>(
      serverUri,
      serverToken,
      ep.grandparentRatingKey,
    );
    const idx = seasons.findIndex((s) => s.ratingKey === ep.parentRatingKey);
    const nextSeason = idx >= 0 ? seasons[idx + 1] : undefined;
    if (!nextSeason) return [];
    const episodes = await getItemChildren<PlexEpisode>(
      serverUri,
      serverToken,
      nextSeason.ratingKey,
    );
    logger.debug("queue", "fetched next season for queue", {
      nextSeasonRatingKey: nextSeason.ratingKey,
      count: episodes.length,
    });
    return episodes.map(episodeToQueueItem);
  } catch (err) {
    logger.warn("queue", "next-season fetch failed", String(err));
    return [];
  }
}

/**
 * Auto-populate the playback queue when an episode starts playing.
 * Fetches remaining episodes in the current season and queues them.
 * When the last episode of an automatic queue starts, whether playback
 * began on it or reached it through the queue, the next season is appended
 * so autoplay carries on across seasons.
 *
 * For anything that is not an episode, an automatic episode queue left
 * over from earlier playback is cleared; a user-built queue is kept.
 */
export function useQueueAutoPopulate(
  serverUri: string | undefined,
  serverToken: string | undefined,
  ratingKey: string | undefined,
  itemType: string | undefined,
) {
  const { setQueue, clearQueue, queue } = useQueue();
  const populatedRef = useRef<string | null>(null);
  // Latest queue for async work: the user can edit it while a fetch runs.
  const queueRef = useRef(queue);
  queueRef.current = queue;

  useEffect(() => {
    if (!serverUri || !serverToken || !ratingKey || !itemType) return;

    if (itemType !== "episode") {
      // A movie (or anything that is not an episode). Keep a user-built
      // queue's position in step when the item is in it; otherwise drop a
      // leftover automatic episode queue so Up Next and Next/Previous do
      // not offer the old show's episodes (BAD-718). A user-built queue
      // that does not contain this item is kept as it is — the player
      // treats it as detached (see utils/queue-relation.ts).
      populatedRef.current = null;
      const idx = queue.items.findIndex((item) => item.ratingKey === ratingKey);
      if (idx !== -1) {
        if (idx !== queue.currentIndex) {
          setQueue(queue.items, idx, queue.shuffled, queue.source);
        }
      } else if (queue.source !== "user-built" && queue.items.length > 0) {
        logger.debug("queue", "cleared automatic episode queue for non-episode playback", {
          ratingKey,
          itemType,
          clearedLength: queue.items.length,
        });
        clearQueue();
      }
      return;
    }

    // Don't re-populate if we already populated for this ratingKey
    if (populatedRef.current === ratingKey) return;

    // Don't re-populate if the queue already contains this ratingKey
    // (user navigated to next ep via queue). Preserve the existing
    // queue.source — could be "user-built" if the user Play-All'd a
    // playlist whose first item happens to be an episode, in which case
    // we MUST NOT downgrade it to "auto-episodes".
    const inQueue = queue.items.some((item) => item.ratingKey === ratingKey);
    if (inQueue) {
      // Update currentIndex to match
      const idx = queue.items.findIndex((item) => item.ratingKey === ratingKey);
      if (idx !== -1 && idx !== queue.currentIndex) {
        setQueue(queue.items, idx, queue.shuffled, queue.source);
      }
      populatedRef.current = ratingKey;

      // Reached the end of an automatic queue: carry on into the next season.
      // A user-built queue ends where the user ended it.
      if (idx === queue.items.length - 1 && queue.source !== "user-built") {
        void (async () => {
          try {
            const ep = await getItemMetadata<PlexEpisode>(serverUri, serverToken, ratingKey);
            if (!ep || ep.type !== "episode") return;
            const nextItems = await fetchNextSeasonItems(serverUri, serverToken, ep);
            const latest = queueRef.current;
            const known = new Set(latest.items.map((item) => item.ratingKey));
            const added = nextItems.filter((item) => !known.has(item.ratingKey));
            // Skip if the queue was replaced, extended or taken over meanwhile.
            if (
              added.length === 0 ||
              latest.source === "user-built" ||
              latest.items[latest.items.length - 1]?.ratingKey !== ratingKey
            ) {
              return;
            }
            setQueue([...latest.items, ...added], latest.currentIndex, latest.shuffled, "auto-episodes");
          } catch (err) {
            logger.warn("queue", "extending into next season failed", String(err));
          }
        })();
      }
      return;
    }

    populatedRef.current = ratingKey;

    // Clear any stale queue immediately (e.g. a previous session persisted
    // in localStorage) so hasNextItem does not read wrong data during the
    // async fetch. The queue is replaced once the fetch resolves.
    setQueue([], -1, undefined, "auto-episodes");

    (async () => {
      try {
        const ep = await getItemMetadata<PlexEpisode>(serverUri, serverToken, ratingKey);
        if (!ep || ep.type !== "episode") return;

        // Fetch all episodes in the same season
        const seasonEpisodes = await getItemChildren<PlexEpisode>(
          serverUri,
          serverToken,
          ep.parentRatingKey,
        );

        // Find current episode's position and include it plus all after
        const currentIdx = seasonEpisodes.findIndex((e) => e.ratingKey === ratingKey);
        if (currentIdx === -1) return;

        const remainingInSeason = seasonEpisodes.slice(currentIdx);

        const queueItems: QueueItem[] = remainingInSeason.map(episodeToQueueItem);

        // On a season finale the queue would otherwise end here (prexu-0cs).
        if (remainingInSeason.length === 1) {
          queueItems.push(...(await fetchNextSeasonItems(serverUri, serverToken, ep)));
        }

        if (queueItems.length > 0) {
          // Tag as auto-episodes so movie playback won't see this stale
          // queue and pop PostPlay against it (see Player.tsx hasNextItem).
          logger.debug("queue", "auto-populated episode queue", {
            ratingKey,
            queueLength: queueItems.length,
          });
          setQueue(queueItems, 0, undefined, "auto-episodes"); // current episode is index 0
        }
      } catch (err) {
        logger.warn("queue", "auto-populate failed", String(err));
      }
    })();
  }, [serverUri, serverToken, ratingKey, itemType]); // eslint-disable-line react-hooks/exhaustive-deps
}
