/**
 * Download metadata storage — tracks which items have been downloaded.
 *
 * Retention (prexu-wl3b.10): the `prexu_downloads` list is bounded by age-based
 * eviction of rows that no longer own anything on disk. Only `cancelled` rows
 * qualify — native code keeps partial bytes across errors, pauses and restarts
 * and removes them only on cancel, so every other status may still point at a
 * file the user can play or resume. A byte cap was rejected: it would have to
 * stop evicting once only file-backed rows were left, so it cannot bound the
 * store any better than age-based eviction does, and it would make which rows
 * survive depend on the length of their titles.
 */

import type { DownloadItem } from "../../types/downloads";
import { STORAGE_KEYS, localStore } from "./backends";

/** How long a cancelled row stays visible before it is dropped from storage. */
export const CANCELLED_DOWNLOAD_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

export async function getDownloadItems(): Promise<DownloadItem[]> {
  return (await localStore.get<DownloadItem[]>(STORAGE_KEYS.DOWNLOADS)) ?? [];
}

export async function saveDownloadItems(items: DownloadItem[]): Promise<void> {
  await localStore.set(STORAGE_KEYS.DOWNLOADS, items.map(({ artworkDataUrl: _artwork, ...item }) => item));
}

/**
 * Split saved rows into those to keep and those to evict. A cancelled row with
 * no `cancelledAt` (written before retention existed) is stamped with `now`,
 * so it gets the full retention period rather than disappearing at once.
 */
export function evictStaleDownloadRows(
  items: DownloadItem[],
  now: number,
): { kept: DownloadItem[]; evicted: DownloadItem[]; changed: boolean } {
  const kept: DownloadItem[] = [];
  const evicted: DownloadItem[] = [];
  let changed = false;
  for (const item of items) {
    if (item.status !== "cancelled") {
      kept.push(item);
      continue;
    }
    const cancelledAt = item.cancelledAt;
    if (cancelledAt === undefined || !Number.isFinite(cancelledAt) || cancelledAt > now) {
      kept.push({ ...item, cancelledAt: now });
      changed = true;
    } else if (now - cancelledAt >= CANCELLED_DOWNLOAD_RETENTION_MS) {
      evicted.push(item);
      changed = true;
    } else {
      kept.push(item);
    }
  }
  return { kept, evicted, changed };
}
