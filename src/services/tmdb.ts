/**
 * TMDb (The Movie Database) API client.
 *
 * All requests are proxied through the relay server, which holds the TMDb API
 * key as an environment variable. This keeps the key off the client.
 */

import type {
  TmdbMovie,
  TmdbTvShow,
  TmdbSearchResult,
  TmdbSearchMovieResponse,
  TmdbSearchTvResponse,
  TmdbFindResponse,
} from "../types/content-request";
import { getAuth, getRelayHttpUrl, getRelayUrl, getServer, relayTokenFor } from "./storage";
import { CONNECTIVITY_TIMEOUT_MS, timedFetch } from "./plex-api";
import { logger, redactUrl } from "./logger";
import { RELAY_NOT_AUTHORIZED } from "./watch-sync";

const TMDB_IMAGE_BASE = "https://image.tmdb.org/t/p";

/** Resolve the relay HTTP base URL, using a cached serverUri if available. */
let cachedRelayHttp: string | null = null;

async function relayBase(): Promise<string> {
  if (cachedRelayHttp) return cachedRelayHttp;
  const server = await getServer();
  cachedRelayHttp = await getRelayHttpUrl(server?.uri);
  return cachedRelayHttp;
}

/** Reset cached relay URL (call when server selection changes). */
export function resetTmdbRelayCache(): void {
  cachedRelayHttp = null;
  statusResult = null;
  statusExpiresAt = 0;
  statusBackoffMs = STATUS_BACKOFF_MIN_MS;
}

/**
 * Error raised when the relay (or its TMDb proxy) cannot answer. Its message is
 * plain language for the UI; the request URL is logged, never shown.
 */
export class TmdbUnavailableError extends Error {
  constructor(message = "Online details are unavailable right now.") {
    super(message);
    this.name = "TmdbUnavailableError";
  }
}

/**
 * The relay only serves signed-in Plex users (on a friends-only relay, the
 * operator's Plex friends) and checks this token against plex.tv on every
 * `/tmdb/*` route, `/tmdb/status` included. Header, not query string, so it
 * never lands in a URL.
 */
async function relayHeaders(): Promise<Record<string, string>> {
  const auth = await getAuth();
  if (!auth?.authToken) return {};
  // A server-suggested relay gets that server's token, never the account token.
  const token = await relayTokenFor(await getRelayUrl(), auth.authToken);
  return { "X-Plex-Token": token };
}

/** Fetch JSON from the relay TMDb proxy. */
async function relayFetch<T>(path: string): Promise<T> {
  const base = await relayBase();
  const url = `${base}${path}`;
  let resp: Response;
  try {
    resp = await timedFetch(url, { headers: await relayHeaders() });
  } catch (err) {
    logger.warn("tmdb", "Relay TMDb request failed", {
      url: redactUrl(url),
      error: err instanceof Error ? err.message : String(err),
    });
    noteTmdbFailure();
    throw new TmdbUnavailableError();
  }

  if (!resp.ok) {
    logger.warn("tmdb", "Relay TMDb request rejected", {
      url: redactUrl(url),
      status: resp.status,
    });
    // The relay's one refusal text, shown as sent.
    if (resp.status === 401) throw new TmdbUnavailableError(RELAY_NOT_AUTHORIZED);
    throw new TmdbUnavailableError();
  }

  return resp.json() as Promise<T>;
}

// ── Relay TMDb health (cached, with backoff) ──

const STATUS_OK_TTL_MS = 5 * 60_000;
const STATUS_BACKOFF_MIN_MS = 30_000;
const STATUS_BACKOFF_MAX_MS = 10 * 60_000;

let statusResult: boolean | null = null;
let statusExpiresAt = 0;
let statusBackoffMs = STATUS_BACKOFF_MIN_MS;
let statusInFlight: Promise<boolean> | null = null;

function noteTmdbFailure(): void {
  statusResult = false;
  statusExpiresAt = Date.now() + statusBackoffMs;
  statusBackoffMs = Math.min(statusBackoffMs * 2, STATUS_BACKOFF_MAX_MS);
}

/**
 * Check whether the relay answers and has a TMDb key. The answer is cached:
 * success for five minutes, failure for 30 s doubling to ten minutes, so a
 * missing relay costs one short probe rather than a request per screen.
 */
export async function isTmdbAvailable(): Promise<boolean> {
  if (statusResult !== null && Date.now() < statusExpiresAt) return statusResult;
  if (statusInFlight) return statusInFlight;

  statusInFlight = (async () => {
    try {
      const base = await relayBase();
      const resp = await timedFetch(`${base}/tmdb/status`, {
        headers: await relayHeaders(),
        timeoutMs: CONNECTIVITY_TIMEOUT_MS,
        retries: 0,
      });
      if (resp.ok) {
        statusResult = true;
        statusExpiresAt = Date.now() + STATUS_OK_TTL_MS;
        statusBackoffMs = STATUS_BACKOFF_MIN_MS;
        return true;
      }
      logger.info(
        "tmdb",
        resp.status === 401 ? "Relay refused this account" : "Relay has no TMDb key",
        { status: resp.status }
      );
    } catch (err) {
      logger.info("tmdb", "Relay unreachable; TMDb extras disabled", {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    noteTmdbFailure();
    return false;
  })();

  try {
    return await statusInFlight;
  } finally {
    statusInFlight = null;
  }
}

/** Search TMDb for movies by title. */
export async function searchTmdbMovies(
  query: string,
  page = 1,
): Promise<{ results: TmdbMovie[]; totalResults: number }> {
  const params = new URLSearchParams({ query, page: String(page) });
  const data = await relayFetch<TmdbSearchMovieResponse>(
    `/tmdb/search/movie?${params}`,
  );
  return { results: data.results, totalResults: data.total_results };
}

/** Search TMDb for TV shows by title. */
export async function searchTmdbTvShows(
  query: string,
  page = 1,
): Promise<{ results: TmdbTvShow[]; totalResults: number }> {
  const params = new URLSearchParams({ query, page: String(page) });
  const data = await relayFetch<TmdbSearchTvResponse>(
    `/tmdb/search/tv?${params}`,
  );
  return { results: data.results, totalResults: data.total_results };
}

/**
 * Look up a movie or TV show by IMDb ID.
 * Returns the first matching result with its media type, or null if not found.
 */
export async function findByImdbId(
  imdbId: string,
): Promise<TmdbSearchResult | null> {
  const data = await relayFetch<TmdbFindResponse>(`/tmdb/find/${imdbId}`);

  const movie = data.movie_results[0];
  if (movie) {
    return { ...movie, media_type: "movie" };
  }
  const tv = data.tv_results[0];
  if (tv) {
    return { ...tv, media_type: "tv" };
  }

  return null;
}

/** Build a full TMDb image URL from a poster/backdrop path. */
export function getTmdbImageUrl(
  path: string | null,
  size: "w92" | "w154" | "w185" | "w342" | "w500" | "w780" | "original" = "w342",
): string | null {
  if (!path) return null;
  return `${TMDB_IMAGE_BASE}/${size}${path}`;
}

// ── Person / Actor endpoints ──

/** TMDB person search result */
export interface TmdbPersonSearchResult {
  id: number;
  name: string;
  profile_path: string | null;
  known_for_department: string;
  known_for: {
    id: number;
    title?: string;
    name?: string;
    media_type: "movie" | "tv";
    poster_path: string | null;
    release_date?: string;
    first_air_date?: string;
    overview: string;
  }[];
}

/** TMDB person detail */
export interface TmdbPersonDetail {
  id: number;
  name: string;
  biography: string;
  birthday: string | null;
  deathday: string | null;
  place_of_birth: string | null;
  profile_path: string | null;
  known_for_department: string;
  also_known_as: string[];
}

/** TMDB combined credits entry */
export interface TmdbCreditEntry {
  id: number;
  title?: string;        // movie title
  name?: string;         // tv show name
  media_type: "movie" | "tv";
  character?: string;
  department?: string;
  job?: string;
  poster_path: string | null;
  release_date?: string;
  first_air_date?: string;
  vote_average: number;
  popularity: number;
}

/** Search TMDB for a person by name. */
export async function searchTmdbPerson(
  query: string,
): Promise<TmdbPersonSearchResult | null> {
  const params = new URLSearchParams({ query });
  const data = await relayFetch<{ results: TmdbPersonSearchResult[] }>(
    `/tmdb/search/person?${params}`,
  );
  return data.results[0] ?? null;
}

/** Get detailed person info from TMDB by person ID. */
export async function getTmdbPersonDetail(
  personId: number,
): Promise<TmdbPersonDetail | null> {
  try {
    return await relayFetch<TmdbPersonDetail>(`/tmdb/person/${personId}`);
  } catch {
    return null;
  }
}

/** Get combined (movie + TV) credits for a person. */
export async function getTmdbPersonCredits(
  personId: number,
): Promise<TmdbCreditEntry[]> {
  try {
    const data = await relayFetch<{ cast: TmdbCreditEntry[]; crew: TmdbCreditEntry[] }>(
      `/tmdb/person/${personId}/credits`,
    );
    return [...data.cast, ...data.crew];
  } catch {
    return [];
  }
}

/** TMDB movie detail response (full detail page) */
export interface TmdbMovieDetail {
  id: number;
  title: string;
  overview: string;
  release_date: string;
  poster_path: string | null;
  backdrop_path: string | null;
  vote_average: number;
  runtime: number | null;
  genres: { id: number; name: string }[];
  tagline: string;
  status: string;
  budget: number;
  revenue: number;
  credits?: {
    cast: { id: number; name: string; character: string; profile_path: string | null; order: number }[];
    crew: { id: number; name: string; job: string; department: string; profile_path: string | null }[];
  };
}

/** TMDB TV show detail response (full detail page) */
export interface TmdbTvDetail {
  id: number;
  name: string;
  overview: string;
  first_air_date: string;
  last_air_date: string | null;
  poster_path: string | null;
  backdrop_path: string | null;
  vote_average: number;
  number_of_seasons: number;
  number_of_episodes: number;
  episode_run_time: number[];
  genres: { id: number; name: string }[];
  tagline: string;
  status: string;
  networks: { id: number; name: string; logo_path: string | null }[];
  credits?: {
    cast: { id: number; name: string; character: string; profile_path: string | null; order: number }[];
    crew: { id: number; name: string; job: string; department: string; profile_path: string | null }[];
  };
}

/** Get TMDB movie details by ID. */
export async function getTmdbMovieDetail(
  movieId: number,
): Promise<TmdbMovieDetail | null> {
  try {
    return await relayFetch<TmdbMovieDetail>(`/tmdb/movie/${movieId}`);
  } catch {
    return null;
  }
}

/** Get TMDB TV show details by ID. */
export async function getTmdbTvDetail(
  tvId: number,
): Promise<TmdbTvDetail | null> {
  try {
    return await relayFetch<TmdbTvDetail>(`/tmdb/tv/${tvId}`);
  } catch {
    return null;
  }
}

/** Validate IMDb ID format (tt followed by 7+ digits). */
export function isValidImdbId(id: string): boolean {
  return /^tt\d{7,}$/.test(id);
}
