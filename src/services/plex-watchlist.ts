/**
 * The signed-in account's Plex watchlist.
 *
 * The watchlist belongs to the plex.tv account, not to a server, and holds
 * movies and whole shows only. Plex does not document these requests; they are
 * the ones Plex's own apps and python-plexapi use
 * (base https://discover.provider.plex.tv, header X-Plex-Token):
 *   GET /library/sections/watchlist/all?sort=watchlistedAt:desc
 *   PUT /actions/addToWatchlist?ratingKey=<id>
 *   PUT /actions/removeFromWatchlist?ratingKey=<id>
 *
 * `<id>` is the last part of a Plex-agent guid (`plex://movie/<id>`), so a
 * library item matched by the Plex agent maps straight to its entry.
 */

import { getPlexTvHeaders, timedFetch } from "./plex-api";
import { plexIdFromGuid } from "./plex-people";
import type { PlexMediaItem } from "../types/library";

const DISCOVER_BASE = "https://discover.provider.plex.tv";
const PAGE_SIZE = 100;
/** Stops a misbehaving response from paging forever. */
const MAX_PAGES = 100;

export interface WatchlistEntry {
  /** Plex metadata id: the last part of `plex://movie/<id>`. */
  id: string;
  type: "movie" | "show";
  title: string;
  year?: number;
  /** Absolute image URL. */
  thumb?: string;
  /** YYYY-MM-DD */
  releaseDate?: string;
  contentRating?: string;
}

interface RawEntry {
  ratingKey?: unknown;
  type?: unknown;
  title?: unknown;
  year?: unknown;
  thumb?: unknown;
  originallyAvailableAt?: unknown;
  contentRating?: unknown;
}

const text = (v: unknown) => (typeof v === "string" && v ? v : undefined);

function toEntry(raw: RawEntry): WatchlistEntry | null {
  const id = text(raw.ratingKey);
  const title = text(raw.title);
  if (!id || !title || (raw.type !== "movie" && raw.type !== "show")) return null;
  return {
    id,
    type: raw.type,
    title,
    year: typeof raw.year === "number" ? raw.year : undefined,
    thumb: text(raw.thumb),
    releaseDate: text(raw.originallyAvailableAt),
    contentRating: text(raw.contentRating),
  };
}

/** The whole watchlist, most recently added first. */
export async function getWatchlist(authToken: string): Promise<WatchlistEntry[]> {
  const headers = await getPlexTvHeaders(authToken);
  const entries = new Map<string, WatchlistEntry>();
  let start = 0;
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = new URLSearchParams({
      sort: "watchlistedAt:desc",
      "X-Plex-Container-Start": String(start),
      "X-Plex-Container-Size": String(PAGE_SIZE),
    });
    const response = await timedFetch(
      `${DISCOVER_BASE}/library/sections/watchlist/all?${params.toString()}`,
      { headers },
    );
    if (!response.ok) throw new Error(`Plex could not load your watchlist (${response.status}).`);
    const body = (await response.json()) as {
      MediaContainer?: { totalSize?: number; Metadata?: RawEntry[] };
    };
    const container = body.MediaContainer;
    if (!container) throw new Error("Plex sent an unexpected watchlist response.");
    const batch = container.Metadata ?? [];
    const before = entries.size;
    for (const raw of batch) {
      const entry = toEntry(raw);
      if (entry && !entries.has(entry.id)) entries.set(entry.id, entry);
    }
    start += batch.length;
    // Without a total, a short page is the last one.
    const total = container.totalSize ?? (batch.length < PAGE_SIZE ? start : Infinity);
    // `entries` not growing means the paging parameters were ignored.
    if (batch.length === 0 || start >= total || entries.size === before) break;
  }
  return [...entries.values()];
}

/** Add or remove one title. Resolves once Plex has accepted the change. */
export async function setOnWatchlist(authToken: string, id: string, on: boolean): Promise<void> {
  const headers = await getPlexTvHeaders(authToken);
  const action = on ? "addToWatchlist" : "removeFromWatchlist";
  const response = await timedFetch(
    `${DISCOVER_BASE}/actions/${action}?ratingKey=${encodeURIComponent(id)}`,
    { method: "PUT", headers },
  );
  if (!response.ok) throw new Error(`Plex rejected the watchlist change (${response.status}).`);
}

export type WatchlistTarget = Pick<WatchlistEntry, "id" | "type" | "title" | "year"> & {
  /** The item is a season or episode, so the target is its show. */
  viaShow: boolean;
};

function typeFromGuid(guid: string | undefined): "movie" | "show" | null {
  if (guid?.startsWith("plex://movie/")) return "movie";
  if (guid?.startsWith("plex://show/")) return "show";
  return null;
}

/** Target for a bare guid, or null when the guid is not a Plex movie or show. */
export function watchlistTargetFromGuid(
  guid: string | undefined,
  title: string,
): WatchlistTarget | null {
  const id = plexIdFromGuid(guid);
  const type = typeFromGuid(guid);
  return id && type ? { id, type, title, viaShow: false } : null;
}

/** Guid of what the watchlist would hold for this item: itself, or its show. */
export function watchlistGuid(item: Partial<PlexMediaItem>): string | undefined {
  const guid =
    item.type === "episode" ? item.grandparentGuid
    : item.type === "season" ? item.parentGuid
    : item.type === "movie" || item.type === "show" ? item.guid
    : undefined;
  return typeFromGuid(guid) ? guid : undefined;
}

/**
 * What the watchlist would hold for a library item. Null for anything Plex
 * cannot list: personal media, unmatched items and legacy-agent libraries.
 */
export function watchlistTarget(item: Partial<PlexMediaItem>): WatchlistTarget | null {
  const viaShow = item.type === "episode" || item.type === "season";
  const title =
    (item.type === "episode" ? item.grandparentTitle : item.type === "season" ? item.parentTitle : item.title) ?? "";
  const target = watchlistTargetFromGuid(watchlistGuid(item), title);
  return target && { ...target, year: viaShow ? undefined : item.year, viaShow };
}
