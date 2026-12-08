/**
 * Library item listing, recently added, and on-deck.
 */

import { fetchMetadata } from "./base";
import { logger } from "../logger";
import type { LibrarySection, PlexMediaItem } from "../../types/library";

// Re-export getLibraryItems from filter module for barrel
export { getLibraryItems } from "./filter";

// ── Recently Added ──

export async function getRecentlyAdded(
  serverUri: string,
  serverToken: string,
  limit: number = 50
): Promise<PlexMediaItem[]> {
  return fetchMetadata(
    serverUri,
    serverToken,
    `/library/recentlyAdded?X-Plex-Container-Size=${limit}`,
    "getRecentlyAdded",
  );
}

/**
 * Fetches recently added items per library section with proper type filtering.
 * For TV show libraries, returns episodes (type=4) instead of seasons.
 * For movie libraries, returns movies (type=1).
 * Results are merged and sorted by addedAt descending.
 */
export async function getRecentlyAddedBySection(
  serverUri: string,
  serverToken: string,
  sections: LibrarySection[],
  limitPerSection: number = 30,
  onProgress?: (items: PlexMediaItem[]) => void,
): Promise<PlexMediaItem[]> {
  const startedAt = performance.now();
  const completed: PlexMediaItem[] = [];
  const fetches = sections
    .filter((s) => s.type === "movie" || s.type === "show")
    .map(async (section) => {
      const requestStartedAt = performance.now();
      // type=1 for movies, type=4 for episodes
      const plexType = section.type === "movie" ? 1 : 4;
      const items = await fetchMetadata(
        serverUri, serverToken,
        `/library/sections/${section.key}/recentlyAdded?type=${plexType}&X-Plex-Container-Start=0&X-Plex-Container-Size=${limitPerSection}`,
        "getRecentlyAddedBySection",
      );
      completed.push(...items);
      onProgress?.([...completed].sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0)));
      logger.info("dashboard", "recent section request complete", {
        type: section.type, ms: Math.round(performance.now() - requestStartedAt),
        count: items.length, limit: limitPerSection,
      });
      return items;
    });

  const results = await Promise.all(fetches);
  const merged = results.flat();

  // Sort by addedAt descending (most recent first)
  merged.sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));

  logger.info("dashboard", "recent aggregation complete", {
    requests: fetches.length, ms: Math.round(performance.now() - startedAt), count: merged.length,
  });
  return merged;
}

/** Items requested from the recently-added TV hub per section. */
export const RECENT_SHOWS_HUB_SIZE = 30;
/**
 * Episodes requested per section when the hub fails. Larger than the hub
 * size because raw episodes are not grouped: a bulk-added series uses up
 * many of them (BAD-705).
 */
export const RECENT_SHOWS_FALLBACK_EPISODES = 200;

/**
 * Recently added TV for one show section, from the Home hub. Plex groups
 * this list already: a show added in bulk comes back as one `show` item
 * (or one `season`), and a lone new episode as an `episode` item, so 30
 * items cover many distinct shows. `/library/sections/{id}/all?type=4`
 * returns raw episodes, where one bulk-added series fills the whole page.
 */
export async function getRecentlyAddedShowsHub(
  serverUri: string,
  serverToken: string,
  sectionKey: string,
  limit: number = RECENT_SHOWS_HUB_SIZE,
): Promise<PlexMediaItem[]> {
  const params = new URLSearchParams({
    type: "2",
    sectionID: sectionKey,
    "X-Plex-Container-Start": "0",
    "X-Plex-Container-Size": String(limit),
  });
  return fetchMetadata(
    serverUri,
    serverToken,
    `/hubs/home/recentlyAdded?${params.toString()}`,
    "getRecentlyAddedShowsHub",
  );
}

/**
 * Recently added TV across all show sections, newest first, ungrouped.
 * Uses {@link getRecentlyAddedShowsHub} per section, and falls back to the
 * newest {@link RECENT_SHOWS_FALLBACK_EPISODES} episodes for any section
 * whose hub request fails. Pass the result to `groupRecentlyAdded`.
 *
 * `onProgress` gets the merged list so far after each section finishes,
 * as {@link getRecentlyAddedBySection} does, so the row fills in early.
 */
export async function getRecentlyAddedShows(
  serverUri: string,
  serverToken: string,
  sections: LibrarySection[],
  onProgress?: (items: PlexMediaItem[]) => void,
): Promise<PlexMediaItem[]> {
  const startedAt = performance.now();
  const showSections = sections.filter((s) => s.type === "show");
  // Per-section results in section order, so partial and final merges agree.
  const done: (PlexMediaItem[] | undefined)[] = showSections.map(() => undefined);
  const merge = () => mergeRecentShowLists(done.filter((l): l is PlexMediaItem[] => !!l));

  const results = await Promise.all(
    showSections.map(async (section, i) => {
      const requestStartedAt = performance.now();
      let items: PlexMediaItem[];
      let source = "hub";
      try {
        items = await getRecentlyAddedShowsHub(serverUri, serverToken, section.key);
      } catch (err) {
        logger.warn("dashboard", "recently added TV hub failed, using episode list", {
          sectionKey: section.key,
          error: err instanceof Error ? err.message : String(err),
        });
        source = "episodes";
        // /recentlyAdded caps at 100 items, so ask /all sorted by addedAt.
        items = await fetchMetadata(
          serverUri, serverToken,
          `/library/sections/${section.key}/all?type=4&sort=addedAt:desc&X-Plex-Container-Start=0&X-Plex-Container-Size=${RECENT_SHOWS_FALLBACK_EPISODES}`,
          "getRecentlyAddedShowsFallback",
        );
      }
      done[i] = items;
      onProgress?.(merge());
      logger.info("dashboard", "recent TV section request complete", {
        source, ms: Math.round(performance.now() - requestStartedAt), count: items.length,
      });
      return items;
    }),
  );

  const merged = mergeRecentShowLists(results);
  logger.info("dashboard", "recent TV aggregation complete", {
    requests: results.length, ms: Math.round(performance.now() - startedAt), count: merged.length,
  });
  return merged;
}

/**
 * One section: keep the hub's order. Several: merge by `addedAt`, newest
 * first. The sort is stable, so each hub's own order survives ties.
 */
export function mergeRecentShowLists(lists: PlexMediaItem[][]): PlexMediaItem[] {
  if (lists.length === 1) return lists[0]!;
  return lists.flat().sort((a, b) => (b.addedAt ?? 0) - (a.addedAt ?? 0));
}

// ── On Deck / Continue Watching ──

export async function getOnDeck(
  serverUri: string,
  serverToken: string
): Promise<PlexMediaItem[]> {
  const items = await fetchMetadata(
    serverUri,
    serverToken,
    "/library/onDeck",
    "getOnDeck",
  );
  // Diagnostic for prexu-ix52: the viewOffset PMS actually returned for each
  // deck entry on this refetch, so a hardware run can be lined up against
  // "final offset sent at stop" (plex-playback.ts) to see whether a refetch
  // landed before or after PMS finished ingesting the stop write.
  logger.debug("api", "onDeck refetch viewOffsets", {
    items: items.map((item) => ({
      ratingKey: item.ratingKey,
      viewOffset: item.viewOffset ?? 0,
    })),
  });
  return items;
}
