/**
 * Person (cast/crew) metadata from Plex's own online metadata provider.
 *
 * This is the service Plex Web's person pages use. It needs only the user's
 * plex.tv token (no relay, no TMDb key), so the actor page can show a bio,
 * photo, birth details and full filmography on any setup.
 *
 * Endpoints (base https://discover.provider.plex.tv, header X-Plex-Token):
 *   GET /library/search?query=<name>&searchTypes=people&searchProviders=discover
 *       → MediaContainer.SearchResults[].SearchResult[].Directory (type "person")
 *   GET /library/people/<id>
 *       → MediaContainer.Metadata[0]: title, summary, bornAt, diedAt,
 *         birthPlace, knownFor, thumb
 *   GET /library/people/<id>/credits
 *       → MediaContainer.CreditGroup[] ({ type: "actor" | ... }) each with
 *         Credit[] ({ role, order, Metadata: { ratingKey, title, type, year,
 *         thumb, imdbRatingCount } })
 *
 * A credit's Metadata.ratingKey is the same id a Plex-agent library item
 * carries in its guid (`plex://movie/<ratingKey>`), which lets us match
 * credits to items on the user's server without comparing titles.
 */

import { getPlexTvHeaders, timedFetch } from "./plex-api";
import { logger } from "./logger";

const DISCOVER_BASE = "https://discover.provider.plex.tv";

export interface PlexPerson {
  id: string;
  name: string;
  summary: string | null;
  bornAt: string | null;
  diedAt: string | null;
  birthPlace: string | null;
  knownFor: string | null;
  thumb: string | null;
}

export interface PlexPersonCredit {
  /** Plex metadata id; matches `plex://<type>/<id>` guids on server items. */
  id: string;
  title: string;
  type: "movie" | "show";
  year: number | null;
  role: string | null;
  thumb: string | null;
  /** Popularity proxy used to pick "Known For". */
  ratingCount: number;
}

interface DiscoverPersonDirectory {
  metadataId?: string;
  ratingKey?: string;
  title?: string;
  type?: string;
}

interface DiscoverPersonMetadata {
  ratingKey?: string;
  metadataId?: string;
  title?: string;
  summary?: string;
  bornAt?: string;
  diedAt?: string;
  birthPlace?: string;
  knownFor?: string;
  thumb?: string;
}

interface DiscoverCredit {
  role?: string;
  Metadata?: {
    ratingKey?: string;
    title?: string;
    type?: string;
    year?: number;
    thumb?: string;
    imdbRatingCount?: number;
  };
}

const personCache = new Map<string, Promise<PlexPerson | null>>();
const creditsCache = new Map<string, Promise<PlexPersonCredit[]>>();

async function discoverGet<T>(authToken: string, path: string): Promise<T> {
  const headers = await getPlexTvHeaders(authToken);
  const resp = await timedFetch(`${DISCOVER_BASE}${path}`, { headers, retries: 0 });
  if (!resp.ok) {
    throw new Error(`Plex metadata request failed: ${resp.status}`);
  }
  return (await resp.json()) as T;
}

function normalizeName(name: string): string {
  return name.normalize("NFKD").replace(/[̀-ͯ]/g, "").trim().toLowerCase();
}

const personIdCache = new Map<string, Promise<string | null>>();

/** Cache a pending lookup, but never pin a failure: the next visit retries. */
function cachePending<T>(cache: Map<string, Promise<T>>, key: string, pending: Promise<T>): Promise<T> {
  cache.set(key, pending);
  pending.catch(() => cache.delete(key));
  return pending;
}

/**
 * Plex metadata id for a person name, or null when Plex has no exact
 * (accent-insensitive) name match. One discover search request.
 */
export function findPlexPersonId(authToken: string, name: string): Promise<string | null> {
  const key = normalizeName(name);
  const cached = personIdCache.get(key);
  if (cached) return cached;

  return cachePending(
    personIdCache,
    key,
    (async () => {
      const params = new URLSearchParams({
        query: name,
        searchTypes: "people",
        searchProviders: "discover",
        limit: "10",
      });
      const search = await discoverGet<{
        MediaContainer?: {
          SearchResults?: { SearchResult?: { Directory?: DiscoverPersonDirectory }[] }[];
        };
      }>(authToken, `/library/search?${params}`);

      const people = (search.MediaContainer?.SearchResults ?? [])
        .flatMap((g) => g.SearchResult ?? [])
        .map((r) => r.Directory)
        .filter((d): d is DiscoverPersonDirectory => d?.type === "person");
      const match = people.find((p) => normalizeName(p.title ?? "") === key);
      return match?.metadataId ?? match?.ratingKey ?? null;
    })(),
  );
}

/** Plex person detail (bio, photo, birth details) for a Plex person id. */
export function getPlexPersonDetail(
  authToken: string,
  id: string,
  name: string,
): Promise<PlexPerson | null> {
  const cached = personCache.get(id);
  if (cached) return cached;

  return cachePending(
    personCache,
    id,
    (async () => {
      const detail = await discoverGet<{ MediaContainer?: { Metadata?: DiscoverPersonMetadata[] } }>(
        authToken,
        `/library/people/${encodeURIComponent(id)}`,
      );
      const m = detail.MediaContainer?.Metadata?.[0];
      if (!m) return null;
      return {
        id,
        name: m.title ?? name,
        summary: m.summary?.trim() || null,
        bornAt: m.bornAt ?? null,
        diedAt: m.diedAt ?? null,
        birthPlace: m.birthPlace ?? null,
        knownFor: m.knownFor ?? null,
        thumb: m.thumb ?? null,
      };
    })(),
  );
}

/**
 * Look up a person by name and return their Plex detail, or null when Plex
 * has no match. Prefers an exact (accent-insensitive) name match.
 */
export async function getPlexPersonByName(
  authToken: string,
  name: string,
): Promise<PlexPerson | null> {
  const id = await findPlexPersonId(authToken, name);
  return id ? getPlexPersonDetail(authToken, id, name) : null;
}

/** Acting credits for a Plex person id, newest first, deduped. */
export function getPlexPersonCredits(
  authToken: string,
  personId: string,
): Promise<PlexPersonCredit[]> {
  const cached = creditsCache.get(personId);
  if (cached) return cached;

  const pending = (async () => {
    const data = await discoverGet<{
      MediaContainer?: { CreditGroup?: { type?: string; Credit?: DiscoverCredit[] }[] };
    }>(authToken, `/library/people/${encodeURIComponent(personId)}/credits`);

    const seen = new Set<string>();
    const credits: PlexPersonCredit[] = [];
    for (const group of data.MediaContainer?.CreditGroup ?? []) {
      if (group.type !== "actor") continue;
      for (const c of group.Credit ?? []) {
        const md = c.Metadata;
        if (!md?.ratingKey || !md.title) continue;
        if (md.type !== "movie" && md.type !== "show") continue;
        if (seen.has(md.ratingKey)) continue;
        seen.add(md.ratingKey);
        credits.push({
          id: md.ratingKey,
          title: md.title,
          type: md.type,
          year: md.year ?? null,
          role: c.role?.trim() || null,
          thumb: md.thumb ?? null,
          ratingCount: md.imdbRatingCount ?? 0,
        });
      }
    }
    credits.sort((a, b) => (b.year ?? 0) - (a.year ?? 0));
    return credits;
  })();

  creditsCache.set(personId, pending);
  pending.catch(() => creditsCache.delete(personId));
  return pending;
}

/** Top credits by popularity, skipping "Self" appearances. */
export function pickKnownFor(credits: PlexPersonCredit[], limit = 15): PlexPersonCredit[] {
  return [...credits]
    .filter((c) => !c.role || !/\b(?:him|her|them|your|my)?sel(?:f|ves)\b/i.test(c.role))
    .sort((a, b) => b.ratingCount - a.ratingCount)
    .slice(0, limit);
}

/** Extract the Plex metadata id from a library item guid (`plex://movie/<id>`). */
export function plexIdFromGuid(guid: string | undefined): string | null {
  const m = guid?.match(/^plex:\/\/(?:movie|show)\/([^/?#]+)/);
  return m?.[1] ?? null;
}

/** Test hook: drop cached lookups. */
export function resetPlexPeopleCache(): void {
  personIdCache.clear();
  personCache.clear();
  creditsCache.clear();
}

/** Log a person lookup failure without the token-bearing request details. */
export function logPlexPersonFailure(actorName: string, err: unknown): void {
  logger.warn("actor", "Plex person metadata unavailable", {
    actorName,
    error: err instanceof Error ? err.message : String(err),
  });
}
