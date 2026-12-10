import { useEffect, useMemo, useState } from "react";
import { getItemsMetadata } from "../services/plex-library";
import { cacheGet, cacheSet } from "../services/api-cache";
import { logger } from "../services/logger";
import { initialSeasonCast, refinedSeasonCast } from "../utils/season-cast";
import type { PlexEpisode, PlexRole } from "../types/library";

/** Refined casts change only when metadata is edited; keep them for back/forward navigation. */
const SEASON_CAST_TTL = 5 * 60_000;

interface Options {
  server: { uri: string; accessToken: string } | null;
  /** The season's trimmed episode list, as loaded for the episode rows. */
  episodes: readonly PlexEpisode[];
  /** The parent show's full cast. */
  showRoles: readonly PlexRole[] | undefined;
  /**
   * The show has one season: the season page stands in for the show page, so
   * it lists the show's cast as-is and needs no extra request.
   */
  singleSeason: boolean;
}

/**
 * Cast for a season page (BAD-711). Returns a usable list at once — never
 * the bare trimmed names when the show has a cast — and, for shows with
 * several seasons, refines it to exactly that season's people from the
 * season's full episode metadata, fetched in one batched request per 50
 * episodes.
 */
export function useSeasonCast({ server, episodes, showRoles, singleSeason }: Options): PlexRole[] {
  const useShowCast = singleSeason && (showRoles?.length ?? 0) > 0;
  const episodeKeys = useMemo(() => episodes.map((e) => e.ratingKey).join(","), [episodes]);
  const initial = useMemo(
    () => (useShowCast ? [...showRoles!] : initialSeasonCast(episodes, showRoles)),
    [useShowCast, episodes, showRoles],
  );
  const [refined, setRefined] = useState<{ key: string; roles: PlexRole[] | null } | null>(null);

  const serverUri = server?.uri;
  const serverToken = server?.accessToken;
  useEffect(() => {
    if (useShowCast || !serverUri || !serverToken || !episodeKeys) return;
    const cacheKey = `season-cast:${serverUri}:${episodeKeys}`;
    const cached = cacheGet<{ roles: PlexRole[] | null }>(cacheKey);
    if (cached) {
      setRefined({ key: episodeKeys, roles: cached.roles });
      return;
    }
    const controller = new AbortController();
    const keys = episodeKeys.split(",");
    getItemsMetadata<PlexEpisode>(serverUri, serverToken, keys, controller.signal)
      .then((full) => {
        if (controller.signal.aborted) return;
        const roles = refinedSeasonCast(full, showRoles);
        cacheSet(cacheKey, { roles }, SEASON_CAST_TTL);
        setRefined({ key: episodeKeys, roles });
        logger.debug("detail", "season cast refined from full episode metadata", {
          episodes: keys.length,
          people: roles?.length ?? 0,
        });
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        // Non-fatal: the initial cast stays on screen.
        logger.warn("detail", "season cast refinement failed, keeping show cast", {
          episodes: keys.length,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    return () => controller.abort();
  }, [useShowCast, serverUri, serverToken, episodeKeys, showRoles]);

  if (!useShowCast && refined?.key === episodeKeys && refined.roles) return refined.roles;
  return initial;
}
