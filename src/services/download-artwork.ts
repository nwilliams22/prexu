import type { LazyStore } from "@tauri-apps/plugin-store";
import type { DownloadItem } from "../types/downloads";
import { getImageUrl } from "./plex-library/images";

// Keep image bytes out of localStorage's small quota and out of auth storage.
// Explicit saves make a completed write durable before process shutdown.
let storePromise: Promise<LazyStore> | undefined;
function store() {
  storePromise ??= import("@tauri-apps/plugin-store").then(({ LazyStore }) =>
    new LazyStore("download-artwork.json", { defaults: {}, autoSave: false }),
  );
  return storePromise;
}

type ArtworkItem = Pick<DownloadItem, "serverUri" | "ratingKey" | "thumb">;
export function artworkKey(item: Pick<DownloadItem, "serverUri" | "ratingKey">): string {
  return JSON.stringify([item.serverUri, item.ratingKey]);
}

// Serialise each item's writes and deletion, including a still-running fetch.
// Deleting during a request must not let its late result recreate the asset.
const operations = new Map<string, Promise<unknown>>();
function serial<T>(key: string, action: () => Promise<T>): Promise<T> {
  const pending = (operations.get(key) ?? Promise.resolve()).catch(() => {}).then(action);
  operations.set(key, pending);
  void pending.finally(() => {
    if (operations.get(key) === pending) operations.delete(key);
  }).catch(() => {});
  return pending;
}

const MAX_BYTES = 256 * 1024;

// Whole-store budget (prexu-wl3b.11). Entries are evicted with their download,
// but the store is also LRU-bounded so a missed delete or a very long Downloads
// list cannot grow the file without limit. Sizes are data-URL characters, which
// is what the JSON file holds. A worst-case entry (MAX_BYTES as base64) is about
// 350 KB, so the byte budget keeps the file under 25 MB on its own.
export const MAX_ARTWORK_ENTRIES = 500;
export const MAX_ARTWORK_STORE_CHARS = 20 * 1024 * 1024;

// Recency for this session. Keys not touched since launch sort as oldest, in
// the store's own key order.
const recency = new Map<string, number>();
let clock = 0;
function touch(key: string) { recency.set(key, ++clock); }

/** Evict least-recently-used entries, never `keep`, until within budget. */
async function enforceBudget(cache: LazyStore, keep?: string): Promise<boolean> {
  const sizes = new Map<string, number>();
  let total = 0;
  for (const key of await cache.keys()) {
    const value = await cache.get<unknown>(key);
    const size = typeof value === "string" ? value.length : 0;
    sizes.set(key, size);
    total += size;
  }
  if (sizes.size <= MAX_ARTWORK_ENTRIES && total <= MAX_ARTWORK_STORE_CHARS) return false;
  const oldestFirst = [...sizes.keys()]
    .filter((key) => key !== keep)
    .sort((a, b) => (recency.get(a) ?? 0) - (recency.get(b) ?? 0));
  let count = sizes.size;
  for (const key of oldestFirst) {
    if (count <= MAX_ARTWORK_ENTRIES && total <= MAX_ARTWORK_STORE_CHARS) break;
    await cache.delete(key);
    recency.delete(key);
    total -= sizes.get(key)!;
    count -= 1;
  }
  return true;
}
async function fetchArtwork(item: ArtworkItem, token: string): Promise<string> {
  const { fetch } = await import("@tauri-apps/plugin-http");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    const url = new URL(getImageUrl(item.serverUri, "", item.thumb, 80, 120));
    url.searchParams.delete("X-Plex-Token");
    const response = await fetch(url.toString(), {
      headers: { "X-Plex-Token": token },
      signal: controller.signal,
      maxRedirections: 0,
      connectTimeout: 5000,
    });
    const mime = response.headers.get("content-type")?.split(";")[0]?.trim();
    if (!response.ok || !mime || !["image/jpeg", "image/png", "image/webp"].includes(mime)) {
      throw new Error("Artwork response is not a supported image");
    }
    if (Number(response.headers.get("content-length")) > MAX_BYTES) throw new Error("Artwork too large");
    const reader = response.body?.getReader();
    if (!reader) throw new Error("Artwork response has no body");
    let binary = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (binary.length + value.length > MAX_BYTES) throw new Error("Artwork too large");
        for (const byte of value) binary += String.fromCharCode(byte);
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    if (!binary.length) throw new Error("Artwork response is empty");
    return `data:${mime};base64,${btoa(binary)}`;
  } finally {
    clearTimeout(timer);
  }
}

/** Read locally first. Only the matching server's credential may fill a miss. */
export function loadDownloadArtwork(item: ArtworkItem, token?: string): Promise<string | undefined> {
  if (!("__TAURI_INTERNALS__" in window)) return Promise.resolve(undefined);
  return serial(artworkKey(item), async () => {
    const cache = await store();
    const saved = await cache.get<string>(artworkKey(item));
    if (saved) { touch(artworkKey(item)); return saved; }
    if (!token || !item.thumb) return undefined;
    const data = await fetchArtwork(item, token);
    await cache.set(artworkKey(item), data);
    touch(artworkKey(item));
    await enforceBudget(cache, artworkKey(item));
    await cache.save();
    return data;
  });
}

export function deleteDownloadArtwork(item: ArtworkItem): Promise<void> {
  if (!("__TAURI_INTERNALS__" in window)) return Promise.resolve();
  return serial(artworkKey(item), async () => {
    const cache = await store();
    await cache.delete(artworkKey(item));
    recency.delete(artworkKey(item));
    await cache.save();
  });
}

/**
 * Keep only artwork whose download is still listed, then apply the store
 * budget. Covers a crash between metadata deletion and the cache save, and
 * rows removed without a per-item delete (for example retention eviction).
 */
export async function pruneDownloadArtwork(items: ArtworkItem[]): Promise<void> {
  if (!("__TAURI_INTERNALS__" in window)) return;
  const cache = await store();
  const retained = new Set(items.map(artworkKey));
  for (const key of await cache.keys()) {
    if (!retained.has(key)) {
      await serial(key, async () => { await cache.delete(key); recency.delete(key); await cache.save(); });
    }
  }
  if (await enforceBudget(cache)) await cache.save();
}
