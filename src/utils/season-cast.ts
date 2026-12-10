/**
 * Season-page cast (BAD-711).
 *
 * Plex trims the episode list a season page loads (`/library/metadata/{season}/children`):
 * each episode carries at most a few `Role` entries, and each is just
 * `{ tag: "Name" }` — no photo, no character name. The show's own metadata has
 * the full cast with photos, and so does each episode's full metadata.
 *
 * These helpers build the season's cast in two steps:
 * 1. {@link initialSeasonCast}: immediately, from data the page already has —
 *    the show's cast, with the people named in this season's episodes first.
 * 2. {@link refinedSeasonCast}: once the season's full episode metadata has
 *    loaded (one batched request) — exactly this season's people, in the order
 *    they appear, so anthology shows list that season's cast and not every
 *    season's.
 *
 * Both fill a missing photo or character name from the show's entry for the
 * same person.
 */
import type { PlexMediaItem, PlexRole, PlexSeason, PlexShow } from "../types/library";

/**
 * Whether a season page stands in for its show's page: the show has exactly
 * one season. With "Skip seasons page for single-season shows" on (the
 * default) the user never sees the show page for these, so the season page
 * carries the show's information and shelves (BAD-711).
 */
export function isSingleSeasonPage(
  item: PlexMediaItem | null,
  parentShow: PlexShow | null,
  siblingSeasons: readonly PlexSeason[],
): parentShow is PlexShow {
  return item?.type === "season" && parentShow !== null && siblingSeasons.length === 1;
}

interface HasRoles {
  Role?: PlexRole[];
}

/** First occurrence of every person across the episodes, in season order. */
export function collectEpisodeRoles(episodes: readonly HasRoles[]): PlexRole[] {
  const roles: PlexRole[] = [];
  const seen = new Set<string>();
  for (const ep of episodes) {
    for (const role of ep.Role ?? []) {
      if (!role.tag || seen.has(role.tag)) continue;
      seen.add(role.tag);
      roles.push(role);
    }
  }
  return roles;
}

/** Fill a role's missing photo / character name from the show's entry for the same person. */
function enrich(role: PlexRole, showRole: PlexRole | undefined): PlexRole {
  if (!showRole) return role;
  if (role.thumb && role.role) return role;
  return {
    ...showRole,
    ...role,
    thumb: role.thumb || showRole.thumb,
    role: role.role || showRole.role,
  };
}

function byName(roles: readonly PlexRole[] | undefined): Map<string, PlexRole> {
  const map = new Map<string, PlexRole>();
  for (const r of roles ?? []) if (r.tag && !map.has(r.tag)) map.set(r.tag, r);
  return map;
}

/**
 * Cast to show before the full episode metadata arrives: the show's cast, with
 * the people this season's (trimmed) episode list names moved to the front in
 * season order. People named only in the episode list are kept as well. When
 * the show has no cast, the episode names are all there is.
 */
export function initialSeasonCast(
  trimmedEpisodes: readonly HasRoles[],
  showRoles: readonly PlexRole[] | undefined,
): PlexRole[] {
  const show = byName(showRoles);
  const seasonFirst = collectEpisodeRoles(trimmedEpisodes).map((r) => enrich(r, show.get(r.tag)));
  const named = new Set(seasonFirst.map((r) => r.tag));
  const rest = (showRoles ?? []).filter((r) => r.tag && !named.has(r.tag));
  return [...seasonFirst, ...rest];
}

/**
 * Cast once the season's full episode metadata has loaded: exactly the people
 * in this season's episodes, in order of appearance, enriched from the show.
 * Returns `null` when the full metadata has no cast at all, so the caller
 * keeps the initial list instead of emptying the row.
 */
export function refinedSeasonCast(
  fullEpisodes: readonly HasRoles[],
  showRoles: readonly PlexRole[] | undefined,
): PlexRole[] | null {
  const roles = collectEpisodeRoles(fullEpisodes);
  if (roles.length === 0) return null;
  const show = byName(showRoles);
  return roles.map((r) => enrich(r, show.get(r.tag)));
}
