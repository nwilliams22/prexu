import { useCallback, useEffect, useMemo, useState } from "react";
import { getItemByGuid } from "../services/plex-library";
import { onWatchStateChangedDetail } from "../services/watch-state-events";
import { logger } from "../services/logger";
import type { WatchlistEntry } from "../services/plex-watchlist";
import type { PlexMediaItem } from "../types/library";
import type { ServerData } from "../types/plex";

const CONCURRENCY = 6;
/** A match is reused this long before it is looked up again. */
const FRESH_MS = 60_000;
/** Give up on the rest after this many failures: the server is not answering. */
const MAX_FAILURES = 3;

type Cached = { item: PlexMediaItem | null; at: number };
const cache = new Map<string, Cached>();

/** Drop everything, e.g. when the account or server changes. */
export function clearServerMatches(): void {
  cache.clear();
}

const cacheKey = (uri: string, id: string) => `${uri}|${id}`;

export interface ServerMatches {
  /** id → the server's item, or null when it has none. Absent: not known yet. */
  matches: ReadonlyMap<string, PlexMediaItem | null>;
  isChecking: boolean;
  /** The server stopped answering, so some titles are unknown. */
  failed: boolean;
  /** Look one title up now, for a click that arrives before its check. */
  resolve: (entry: WatchlistEntry) => Promise<PlexMediaItem | null>;
  /** Look a library item up again after it was edited. */
  recheck: (ratingKey: string) => void;
}

/** Which watchlist titles the selected server has. */
export function useServerMatches(
  entries: readonly WatchlistEntry[],
  server: ServerData | null,
): ServerMatches {
  const uri = server?.uri;
  const token = server?.accessToken;
  const [version, setVersion] = useState(0);
  const [run, setRun] = useState(0);
  const [isChecking, setIsChecking] = useState(false);
  const [failed, setFailed] = useState(false);

  const lookup = useCallback(
    async (entry: WatchlistEntry, signal?: AbortSignal) => {
      if (!uri || !token) return null;
      const item = await getItemByGuid(uri, token, entry.type, `plex://${entry.type}/${entry.id}`, signal);
      if (!signal?.aborted) cache.set(cacheKey(uri, entry.id), { item, at: Date.now() });
      return item;
    },
    [uri, token],
  );

  useEffect(() => {
    if (!uri || !token) return;
    const now = Date.now();
    const queue = entries.filter((e) => {
      const hit = cache.get(cacheKey(uri, e.id));
      return !hit || now - hit.at > FRESH_MS;
    });
    setFailed(false);
    if (queue.length === 0) {
      setIsChecking(false);
      return;
    }
    const controller = new AbortController();
    let failures = 0;
    setIsChecking(true);
    const worker = async () => {
      for (let entry = queue.shift(); entry; entry = queue.shift()) {
        if (controller.signal.aborted || failures >= MAX_FAILURES) return;
        try {
          await lookup(entry, controller.signal);
          if (!controller.signal.aborted) setVersion((v) => v + 1);
        } catch (err) {
          if (controller.signal.aborted) return;
          failures++;
          logger.warn("watchlist", "server lookup failed", {
            error: err instanceof Error ? err.name : "unknown",
          });
        }
      }
    };
    void Promise.all(Array.from({ length: CONCURRENCY }, worker)).then(() => {
      if (controller.signal.aborted) return;
      setIsChecking(false);
      setFailed(failures > 0);
    });
    return () => controller.abort();
  }, [entries, uri, token, lookup, run]);

  const recheck = useCallback((ratingKey: string) => {
    for (const cached of cache.values()) {
      // Expired rather than deleted, so the card stays put while it reloads.
      if (cached.item?.ratingKey === ratingKey) cached.at = 0;
    }
    setRun((n) => n + 1);
  }, []);

  useEffect(
    () => onWatchStateChangedDetail(({ ratingKey }) => ratingKey && recheck(ratingKey)),
    [recheck],
  );

  const matches = useMemo(() => {
    const map = new Map<string, PlexMediaItem | null>();
    if (uri) {
      for (const { id } of entries) {
        const hit = cache.get(cacheKey(uri, id));
        if (hit) map.set(id, hit.item);
      }
    }
    return map;
    // `version` counts cache writes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entries, uri, version]);

  return { matches, isChecking, failed, resolve: lookup, recheck };
}
