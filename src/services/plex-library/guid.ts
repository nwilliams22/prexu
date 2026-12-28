/** Library lookup by Plex guid. */

import { fetchMetadata } from "./base";
import type { PlexMediaItem } from "../../types/library";

/**
 * The server's own copy of a Plex movie or show, or null when it has none
 * (or none this user may see). The guid is checked again here because a
 * server that ignored the filter would answer with unrelated items.
 */
export async function getItemByGuid(
  serverUri: string,
  serverToken: string,
  type: "movie" | "show",
  guid: string,
  signal?: AbortSignal,
): Promise<PlexMediaItem | null> {
  const params = new URLSearchParams({
    type: type === "movie" ? "1" : "2",
    guid,
    "X-Plex-Container-Start": "0",
    "X-Plex-Container-Size": "5",
  });
  const items = await fetchMetadata(
    serverUri,
    serverToken,
    `/library/all?${params.toString()}`,
    "getItemByGuid",
    signal,
  );
  return items.find((item) => item.type === type && item.guid === guid) ?? null;
}
