/**
 * Generic TTL cache for API responses with optional localStorage persistence.
 *
 * In-memory layer for fast access during the session. Entries marked as
 * persistent are also written to localStorage so they survive app restarts
 * (e.g. dashboard data for instant startup).
 */

import { logger } from "./logger";

interface CacheEntry<T> {
  data: T;
  timestamp: number;
  ttlMs: number;
}

const STORAGE_PREFIX = "prexu_cache:";

/**
 * Byte budget for all persisted `prexu_cache:*` entries (prexu-wl3b.12).
 * Measured as UTF-16 code units x 2 (key + value), which is how WebView
 * storage quotas count; a sweep evicts oldest-first until under it.
 */
export const CACHE_STORAGE_MAX_BYTES = 2 * 1024 * 1024;

/** Run {@link cacheSweep} after this many persistent {@link cacheSet}s. */
export const CACHE_SWEEP_EVERY_SETS = 50;

let persistSetsSinceSweep = 0;

const store = new Map<string, CacheEntry<unknown>>();

/** Try to restore a persistent entry from localStorage into memory. */
function restoreFromStorage<T>(key: string): CacheEntry<T> | null {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + key);
    if (!raw) return null;
    const entry = JSON.parse(raw) as CacheEntry<T>;
    if (Date.now() - entry.timestamp > entry.ttlMs) {
      localStorage.removeItem(STORAGE_PREFIX + key);
      return null;
    }
    return entry;
  } catch {
    return null;
  }
}

/**
 * Get cached data even if past its TTL, flagging staleness so stale-while-
 * revalidate consumers can render immediately while refetching in the
 * background. Unlike {@link cacheGet}, this never evicts the entry itself —
 * only {@link cacheSet} (overwrite) or {@link cacheInvalidate} remove it.
 *
 * Memory-only (no localStorage fallback) — SWR consumers like item-detail
 * caching don't need cross-restart persistence, matching the project's
 * in-memory-caching-only convention.
 */
export function cacheGetStale<T>(key: string): { data: T; stale: boolean } | null {
  const entry = store.get(key);
  if (!entry) return null;
  return { data: entry.data as T, stale: Date.now() - entry.timestamp > entry.ttlMs };
}

/**
 * Age in milliseconds of an in-memory cache entry, or `null` if the entry is
 * missing or past its own TTL. Lets stale-while-revalidate callers (e.g.
 * useDashboard's mount-time refetch gate) apply their own "fresh enough to
 * skip a refetch" threshold without needing the raw {@link CacheEntry} shape.
 *
 * Memory-only, matching {@link cacheGetStale} — callers that also rely on a
 * localStorage-persisted entry should call {@link cacheGet} first so a disk
 * entry gets promoted into memory before checking its age.
 */
export function cacheGetAge(key: string): number | null {
  const entry = store.get(key);
  if (!entry) return null;
  const age = Date.now() - entry.timestamp;
  if (age > entry.ttlMs) return null;
  return age;
}

/** Get cached data, or null if missing/expired. Checks localStorage fallback. */
export function cacheGet<T>(key: string): T | null {
  // Check in-memory first
  const memEntry = store.get(key);
  if (memEntry) {
    if (Date.now() - memEntry.timestamp > memEntry.ttlMs) {
      store.delete(key);
    } else {
      return memEntry.data as T;
    }
  }

  // Fallback: check localStorage for persistent entries
  const diskEntry = restoreFromStorage<T>(key);
  if (diskEntry) {
    store.set(key, diskEntry); // promote to memory
    return diskEntry.data;
  }

  return null;
}

/**
 * Store data with a TTL (milliseconds).
 * Pass `persist: true` to also write to localStorage for cross-restart caching.
 */
export function cacheSet<T>(
  key: string,
  data: T,
  ttlMs: number,
  persist = false,
): void {
  const entry: CacheEntry<T> = { data, timestamp: Date.now(), ttlMs };
  store.set(key, entry);
  if (persist) {
    const storageKey = STORAGE_PREFIX + key;
    const raw = JSON.stringify(entry);
    try {
      localStorage.setItem(storageKey, raw);
    } catch {
      // Storage full: drop expired/oldest entries and retry once. If it still
      // fails (or storage is unavailable) the in-memory cache still works.
      cacheSweep();
      try {
        localStorage.setItem(storageKey, raw);
      } catch {
        // ignore
      }
    }
    persistSetsSinceSweep += 1;
    if (persistSetsSinceSweep >= CACHE_SWEEP_EVERY_SETS) cacheSweep();
  }
}

export interface CacheSweepResult {
  /** `prexu_cache:*` keys examined. */
  scanned: number;
  /** Keys removed because they were past their TTL or unparsable. */
  expired: number;
  /** Live keys removed oldest-first to get under the byte budget. */
  evicted: number;
  /** `prexu_cache:*` bytes left after the sweep. */
  bytes: number;
}

/**
 * Bound the persisted `prexu_cache:*` keys (prexu-wl3b.12). Expired entries
 * are otherwise only removed when the same key is read again, so every
 * section or server ever browsed leaves a key behind. This drops every
 * expired or corrupt entry, then evicts the oldest live entries until the
 * total is at most `maxBytes`. Runs on app start and every
 * {@link CACHE_SWEEP_EVERY_SETS} persistent writes. localStorage only — the
 * in-memory layer is per session and is left alone.
 */
export function cacheSweep(maxBytes = CACHE_STORAGE_MAX_BYTES): CacheSweepResult {
  persistSetsSinceSweep = 0;
  const result: CacheSweepResult = { scanned: 0, expired: 0, evicted: 0, bytes: 0 };
  try {
    const now = Date.now();
    const live: { key: string; timestamp: number; bytes: number }[] = [];
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (!key?.startsWith(STORAGE_PREFIX)) continue;
      result.scanned += 1;
      const raw = localStorage.getItem(key) ?? "";
      let entry: Partial<CacheEntry<unknown>> | null = null;
      try {
        entry = JSON.parse(raw) as Partial<CacheEntry<unknown>>;
      } catch {
        // corrupt — treated as expired below
      }
      if (
        !entry ||
        typeof entry.timestamp !== "number" ||
        typeof entry.ttlMs !== "number" ||
        now - entry.timestamp > entry.ttlMs
      ) {
        localStorage.removeItem(key);
        result.expired += 1;
        continue;
      }
      const bytes = (key.length + raw.length) * 2;
      live.push({ key, timestamp: entry.timestamp, bytes });
      result.bytes += bytes;
    }
    if (result.bytes > maxBytes) {
      live.sort((a, b) => a.timestamp - b.timestamp);
      for (const item of live) {
        if (result.bytes <= maxBytes) break;
        localStorage.removeItem(item.key);
        result.bytes -= item.bytes;
        result.evicted += 1;
      }
    }
  } catch {
    // Storage unavailable — nothing to bound
  }
  if (result.expired > 0 || result.evicted > 0) {
    logger.info("cache", "sweep", { ...result });
  } else {
    logger.debug("cache", "sweep", { ...result });
  }
  return result;
}

/** Remove a single cache entry (memory + localStorage). */
export function cacheInvalidate(key: string): void {
  store.delete(key);
  try {
    localStorage.removeItem(STORAGE_PREFIX + key);
  } catch {
    // ignore
  }
}

/** Remove all entries whose key starts with the given prefix. */
export function cacheInvalidatePrefix(prefix: string): void {
  for (const key of store.keys()) {
    if (key.startsWith(prefix)) store.delete(key);
  }
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const storageKey = localStorage.key(i);
      if (storageKey?.startsWith(STORAGE_PREFIX + prefix)) {
        localStorage.removeItem(storageKey);
      }
    }
  } catch {
    // ignore
  }
}

/**
 * Update in-memory cache entries in place, keyed by a predicate over the key
 * (prexu-8nl0). Unlike {@link cacheInvalidateWhere} (which deletes matches),
 * this REPLACES each matching entry's `data` via `updater` while preserving
 * its original `timestamp`/`ttlMs` by default — a patch is not a fresh fetch,
 * so the entry's freshness clock is left untouched.
 *
 * `updater` returning `undefined` (no applicable change, e.g. the entry's
 * data doesn't contain the item being patched) or the SAME reference it was
 * given leaves that entry alone. Returns the number of entries actually
 * replaced.
 *
 * Pass `{ refreshTtl: true }` (prexu-5mcz) when the patched value is known to
 * be MORE current than anything a fetch could return within the entry's
 * remaining TTL — e.g. the watch-state stop patch writing a just-confirmed
 * viewOffset into a short-TTL item-detail bundle. Without this, an entry that
 * happens to be close to its natural expiry at patch time can cross that
 * expiry moments later, letting an unrelated refetch (a hover-prefetch, a
 * revalidation) race the patch and re-cache a stale value the patch just
 * corrected. The entry's `ttlMs` is preserved as-is; only its `timestamp` is
 * reset to now, giving it a full fresh TTL window from the patch.
 *
 * Memory-only (no localStorage) — matches {@link cacheGetStale}/
 * {@link cacheGetAge}'s in-memory-only convention; today's callers (the
 * optimistic deck/item-detail offset patch in cache-invalidators.ts) never
 * persist these entries.
 */
export function cacheUpdateWhere<T>(
  predicate: (key: string) => boolean,
  updater: (data: T, key: string) => T | undefined,
  options?: { refreshTtl?: boolean },
): number {
  let updatedCount = 0;
  for (const [key, entry] of store) {
    if (!predicate(key)) continue;
    const next = updater(entry.data as T, key);
    if (next === undefined || next === entry.data) continue;
    store.set(key, {
      ...entry,
      data: next,
      timestamp: options?.refreshTtl ? Date.now() : entry.timestamp,
    });
    updatedCount += 1;
  }
  return updatedCount;
}

/** Remove all entries matching a predicate function. */
export function cacheInvalidateWhere(predicate: (key: string) => boolean): void {
  const keysToDelete: string[] = [];
  for (const key of store.keys()) {
    if (predicate(key)) {
      keysToDelete.push(key);
    }
  }
  for (const key of keysToDelete) {
    store.delete(key);
  }
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const storageKey = localStorage.key(i);
      if (
        storageKey?.startsWith(STORAGE_PREFIX) &&
        predicate(storageKey.slice(STORAGE_PREFIX.length))
      ) {
        localStorage.removeItem(storageKey);
      }
    }
  } catch {
    // ignore
  }
}

/** Clear all cached data (memory + localStorage). */
export function cacheClear(): void {
  store.clear();
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith(STORAGE_PREFIX)) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // ignore
  }
}
