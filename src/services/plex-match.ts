/**
 * Plex match/fix metadata API functions.
 * Used to search for metadata matches and apply corrections to library items.
 */

import { getServerHeaders, timedFetch } from "./plex-api";
import { logger } from "./logger";
import type { PlexSearchResult, PlexMatchSearchResponse } from "../types/fix-match";

/**
 * Search for metadata matches for a library item.
 * The Plex server returns a list of potential matches with confidence scores.
 */
export async function searchMatches(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  title: string,
  year?: string,
  agent?: string,
): Promise<PlexSearchResult[]> {
  const headers = await getServerHeaders(serverToken);
  const params = new URLSearchParams({
    manual: "1",
    title,
  });

  if (year) params.set("year", year);
  if (agent) params.set("agent", agent);

  const resp = await timedFetch(
    `${serverUri}/library/metadata/${ratingKey}/matches?${params}`,
    { headers },
  );

  if (!resp.ok) {
    throw new Error(`Match search failed: ${resp.status} ${resp.statusText}`);
  }

  const data: PlexMatchSearchResponse = await resp.json();
  return (data.MediaContainer.SearchResult ?? []).map((r) => ({
    ...r,
    score: normalizeMatchScore(r.score),
  }));
}

/** Match confidence as a 0–100 percent, or null when the server sent none
 *  (the QA server's agent omits it, which used to render "Match: NaN%"). */
export function normalizeMatchScore(score: unknown): number | null {
  const n = typeof score === "string" ? Number(score) : score;
  if (typeof n !== "number" || !Number.isFinite(n) || n < 0) return null;
  return Math.round(Math.min(n <= 1 ? n * 100 : n, 100));
}

/**
 * Search for metadata matches using an IMDb ID.
 * Plex supports passing IMDb IDs via the title parameter with the `imdb-` prefix.
 */
export async function searchMatchByImdb(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  imdbId: string,
  agent?: string,
): Promise<PlexSearchResult[]> {
  // Ensure the ID has the imdb- prefix
  const prefixedId = imdbId.startsWith("imdb-") ? imdbId : `imdb-${imdbId}`;
  return searchMatches(serverUri, serverToken, ratingKey, prefixedId, undefined, agent);
}

/**
 * Apply a selected metadata match to a library item.
 * This updates the item's metadata to the selected match.
 */
export async function applyMatch(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  guid: string,
  name: string,
  year?: number,
): Promise<void> {
  const headers = await getServerHeaders(serverToken);
  const params = new URLSearchParams({
    guid,
    name,
  });

  if (year) params.set("year", String(year));

  const resp = await timedFetch(
    `${serverUri}/library/metadata/${ratingKey}/match?${params}`,
    { method: "PUT", headers },
  );

  if (!resp.ok) {
    throw new Error(`Apply match failed: ${resp.status} ${resp.statusText}`);
  }
}

/**
 * Refresh metadata for a library item.
 * Typically called after applying a match to pull down full metadata.
 */
export async function refreshMetadata(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
): Promise<void> {
  const headers = await getServerHeaders(serverToken);

  const resp = await timedFetch(
    `${serverUri}/library/metadata/${ratingKey}/refresh`,
    { method: "PUT", headers },
  );

  if (!resp.ok) {
    throw new Error(`Metadata refresh failed: ${resp.status} ${resp.statusText}`);
  }
}

export interface AppliedMatch {
  /** Null when Plex accepted the match but the destination could not be loaded. */
  ratingKey: string | null;
  sectionId: string;
}

/** Match success is final; a deleted source key must never invite a second PUT. */
export async function applyMatchAndResolve(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  guid: string,
  name: string,
  year?: number,
): Promise<AppliedMatch> {
  const headers = await getServerHeaders(serverToken);
  // Capture the section before matching: Plex can immediately delete this item.
  const before = await timedFetch(`${serverUri}/library/metadata/${ratingKey}`, { headers });
  if (!before.ok) throw new Error(`Cannot load item before matching: ${before.status}`);
  const data = await before.json();
  const sectionId = String(data.MediaContainer.Metadata?.[0]?.librarySectionID
    ?? data.MediaContainer.librarySectionID ?? "");
  if (!sectionId) throw new Error("Cannot determine the item's library section");

  await applyMatch(serverUri, serverToken, ratingKey, guid, name, year);

  try {
    const refreshed = await timedFetch(`${serverUri}/library/metadata/${ratingKey}/refresh`, {
      method: "PUT", headers,
    });
    if (refreshed.ok) return { ratingKey, sectionId };
    if (refreshed.status === 404) {
      const params = new URLSearchParams({ guid });
      const response = await timedFetch(
        `${serverUri}/library/sections/${encodeURIComponent(sectionId)}/all?${params}`,
        { headers },
      );
      if (response.ok) {
        const result = await response.json();
        const candidates: { ratingKey: string; guid?: string }[] = result.MediaContainer.Metadata ?? [];
        // Check the exact guid too: never choose an unrelated item if PMS ignores a filter.
        const survivor = candidates.find((item) => item.guid === guid && item.ratingKey !== ratingKey);
        if (survivor) return { ratingKey: survivor.ratingKey, sectionId };
      }
    }
  } catch {
    // The write already succeeded. Leave the deleted/stale detail page safely.
  }
  logger.warn("plex-match", "Match accepted; destination unavailable, returning to library");
  return { ratingKey: null, sectionId };
}

/** Get the appropriate Plex agent string for a media type. */
export function getAgentForType(mediaType: string): string {
  switch (mediaType) {
    case "movie":
      return "tv.plex.agents.movie";
    case "show":
    case "episode":
    case "season":
      return "tv.plex.agents.series";
    default:
      return "tv.plex.agents.movie";
  }
}

/** Fold a title for exact-match comparison: case, accents and punctuation. */
export function normalizeMatchTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/**
 * List candidates whose title equals the query before the rest, keeping
 * Plex's own order inside each group. Plex ranks by its own relevance and
 * can put a different title (e.g. "Sharknado" for "Dark Skies", same year)
 * between two same-named films; it never drops or invents a result here.
 */
export function orderMatchResults(
  results: PlexSearchResult[],
  query: string,
): PlexSearchResult[] {
  const wanted = normalizeMatchTitle(query);
  if (!wanted) return results;
  const exact: PlexSearchResult[] = [];
  const rest: PlexSearchResult[] = [];
  for (const r of results) {
    (normalizeMatchTitle(r.name ?? "") === wanted ? exact : rest).push(r);
  }
  return [...exact, ...rest];
}

const PLEX_METADATA_PROVIDER = "https://metadata.provider.plex.tv";
const PLEX_AGENT_GUID = /^plex:\/\/(movie|show)\/([0-9a-f]{24})$/;

/** Number of cast members shown per candidate. */
export const MATCH_CAST_LIMIT = 3;

/**
 * Cast by candidate guid. A resolved `[]` means the provider answered and
 * listed no cast; failures are not cached so a later search can retry.
 */
const castCache = new Map<string, Promise<string[]>>();

/** Test hook: forget cached cast lookups. */
export function clearMatchCastCache(): void {
  castCache.clear();
}

/** True when `guid` is a Plex agent guid whose cast can be looked up. */
export function isCastLookupGuid(guid: string): boolean {
  return PLEX_AGENT_GUID.test(guid);
}

/**
 * Fetch the first cast members for one exact match candidate from Plex's
 * metadata provider, addressed by the candidate's own `plex://` guid (never
 * by title, so two films with the same name cannot swap casts). Resolves
 * `null` when the guid is not a Plex agent guid or the lookup fails; the UI
 * then omits the cast line.
 */
export async function fetchMatchCast(
  guid: string,
  authToken: string | null,
  signal?: AbortSignal,
): Promise<string[] | null> {
  const m = PLEX_AGENT_GUID.exec(guid);
  if (!m) return null;
  let pending = castCache.get(guid);
  if (!pending) {
    pending = (async () => {
      const headers = authToken
        ? await getServerHeaders(authToken)
        : { Accept: "application/json" };
      const resp = await timedFetch(
        `${PLEX_METADATA_PROVIDER}/library/metadata/${m[2]}`,
        { headers, timeoutMs: 8000, retries: 0 },
      );
      if (!resp.ok) throw new Error(`cast lookup ${resp.status}`);
      const data = (await resp.json()) as {
        MediaContainer?: { Metadata?: Array<{ guid?: string; Role?: Array<{ tag?: unknown }> }> };
      };
      const meta = data.MediaContainer?.Metadata?.[0];
      // The provider must answer for the same candidate we asked about.
      if (!meta || meta.guid !== guid) throw new Error("cast lookup guid mismatch");
      return (meta.Role ?? [])
        .map((r) => (typeof r.tag === "string" ? r.tag.trim() : ""))
        .filter((name) => name.length > 0)
        .slice(0, MATCH_CAST_LIMIT);
    })();
    castCache.set(guid, pending);
    pending.catch(() => castCache.delete(guid));
  }
  try {
    const cast = await raceAbort(pending, signal);
    return cast;
  } catch (err) {
    if (signal?.aborted) return null;
    logger.debug("fix-match", "cast lookup failed", {
      kind: m[1],
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function raceAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  if (signal.aborted) return Promise.reject(new DOMException("Aborted", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new DOMException("Aborted", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => { signal.removeEventListener("abort", onAbort); resolve(v); },
      (e) => { signal.removeEventListener("abort", onAbort); reject(e); },
    );
  });
}
