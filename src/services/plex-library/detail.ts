/**
 * Item metadata and children (seasons/episodes) fetching.
 */

import { fetchJson } from "./base";
import type { PlexMediaContainer, PlexMediaItem } from "../../types/library";

// ── Item Detail ──

export async function getItemMetadata<T extends PlexMediaItem>(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  signal?: AbortSignal
): Promise<T> {
  const data = await fetchJson<PlexMediaContainer<T>>(
    serverUri,
    serverToken,
    `/library/metadata/${ratingKey}?includeRatings=1&includeMarkers=1&includeChapters=1`,
    signal
  );
  const items = data.MediaContainer.Metadata;
  const first = items?.[0];
  if (!first) {
    throw new Error(`No metadata found for ratingKey ${ratingKey}`);
  }
  return first;
}

/** Most ratingKeys sent in one batched `/library/metadata/{a,b,c}` request. */
export const METADATA_BATCH_SIZE = 50;

/**
 * Full metadata for several items, batched: Plex accepts a comma-separated
 * ratingKey list on `/library/metadata/`, so a 25-episode season costs one
 * request instead of 25. Unlike the trimmed `/children` list, each item here
 * carries its complete `Role` list (photos and character names).
 */
export async function getItemsMetadata<T extends PlexMediaItem>(
  serverUri: string,
  serverToken: string,
  ratingKeys: readonly string[],
  signal?: AbortSignal
): Promise<T[]> {
  const chunks: string[][] = [];
  for (let i = 0; i < ratingKeys.length; i += METADATA_BATCH_SIZE) {
    chunks.push(ratingKeys.slice(i, i + METADATA_BATCH_SIZE));
  }
  const results = await Promise.all(
    chunks.map((keys) =>
      fetchJson<PlexMediaContainer<T>>(
        serverUri,
        serverToken,
        `/library/metadata/${keys.map(encodeURIComponent).join(",")}`,
        signal
      )
    )
  );
  return results.flatMap((data) => data.MediaContainer.Metadata ?? []);
}

/**
 * Fetch an item for the File info view: every Media version and Part with
 * its streams, plus the external guids (`Guid[]`) that identify the match.
 * Not cached — the point of the view is to show what the server has now.
 * Path visibility (`Part.file`) is whatever Plex returns to this account.
 */
export async function getItemFileInfo<T extends PlexMediaItem>(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  signal?: AbortSignal
): Promise<T> {
  const data = await fetchJson<PlexMediaContainer<T>>(
    serverUri,
    serverToken,
    `/library/metadata/${ratingKey}?includeGuids=1`,
    signal
  );
  const first = data.MediaContainer.Metadata?.[0];
  if (!first) {
    throw new Error(`No metadata found for ratingKey ${ratingKey}`);
  }
  return first;
}

/**
 * Fetch every episode of a show across all seasons.
 * Plex endpoint: /library/metadata/{ratingKey}/allLeaves — same container
 * shape as /children (matches python-plexapi Show.episodes()).
 */
export async function getAllShowEpisodes<T extends PlexMediaItem>(
  serverUri: string,
  serverToken: string,
  ratingKey: string
): Promise<T[]> {
  const data = await fetchJson<PlexMediaContainer<T>>(
    serverUri,
    serverToken,
    `/library/metadata/${ratingKey}/allLeaves`
  );
  return data.MediaContainer.Metadata ?? [];
}

// ── Children (seasons of show, episodes of season) ──

export async function getItemChildren<T extends PlexMediaItem>(
  serverUri: string,
  serverToken: string,
  ratingKey: string,
  signal?: AbortSignal
): Promise<T[]> {
  const data = await fetchJson<PlexMediaContainer<T>>(
    serverUri,
    serverToken,
    `/library/metadata/${ratingKey}/children`,
    signal
  );
  return data.MediaContainer.Metadata ?? [];
}
