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
