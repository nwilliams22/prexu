import type { PlexMediaItem } from "../types/library";
import { plexIdFromGuid } from "../services/plex-people";

/** Stable identity wins. Legacy title matching requires both year and type. */
export function findActorServerItem(
  ids: Map<string, PlexMediaItem>,
  items: PlexMediaItem[],
  credit: { title: string; type: string; year: number | null; plexId?: string },
): PlexMediaItem | null {
  const type = credit.type === "tv" ? "show" : credit.type;
  const exact = credit.plexId ? ids.get(credit.plexId) : undefined;
  if (exact?.type === type) return exact;
  if (!credit.year) return null;
  return items.find(item =>
    item.type === type && item.year === credit.year &&
    item.title.toLowerCase() === credit.title.toLowerCase() &&
    // A conflicting Plex identity cannot be rescued by a title match.
    (!credit.plexId || !plexIdFromGuid(item.guid) || plexIdFromGuid(item.guid) === credit.plexId),
  ) ?? null;
}
