import { useState, useEffect, useMemo, useRef } from "react";
import { getMediaByActor, searchLibrary } from "../services/plex-library";
import { plexIdFromGuid } from "../services/plex-people";
import type { PlexMediaItem } from "../types/library";

export interface PlexActorMedia {
  movies: PlexMediaItem[];
  shows: PlexMediaItem[];
  /** Lowercase title -> PlexMediaItem for "On Server" matching */
  serverItemMap: Map<string, PlexMediaItem>;
  /** Plex metadata id (from `plex://…` guids) -> PlexMediaItem */
  serverIdMap: Map<string, PlexMediaItem>;
  isLoading: boolean;
  error: string | null;
}

const byYear = (a: PlexMediaItem, b: PlexMediaItem) => (b.year ?? 0) - (a.year ?? 0);

/**
 * Media on the user's server featuring an actor. This is the actor page's
 * primary content and needs nothing but the Plex server:
 *
 * 1. Immediately: the `actor=` section filter plus a hub search for the name
 *    (catches voice/guest roles).
 * 2. Once `extraTitlesReady`: a title search for each extra credit title
 *    (from Plex's or TMDb's filmography) not already found, to pick up
 *    items whose role tags are missing. This only ever adds items.
 */
export function usePlexActorMedia(
  serverUri: string | undefined,
  serverToken: string | undefined,
  actorName: string | undefined,
  extraTitles: string[],
  extraTitlesReady: boolean,
): PlexActorMedia {
  const [items, setItems] = useState<PlexMediaItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [primaryDone, setPrimaryDone] = useState(false);
  const itemsRef = useRef<PlexMediaItem[]>([]);

  useEffect(() => {
    if (!serverUri || !serverToken || !actorName) return;
    let cancelled = false;

    (async () => {
      setIsLoading(true);
      setPrimaryDone(false);
      setError(null);

      const [plexResult, plexSearchResult] = await Promise.allSettled([
        getMediaByActor(serverUri, serverToken, actorName),
        searchLibrary(serverUri, serverToken, actorName, 50),
      ]);
      if (cancelled) return;

      const seen = new Set<string>();
      const found: PlexMediaItem[] = [];
      const addItem = (item: PlexMediaItem) => {
        if (seen.has(item.ratingKey)) return;
        if (item.type !== "movie" && item.type !== "show") return;
        seen.add(item.ratingKey);
        found.push(item);
      };

      if (plexResult.status === "fulfilled") {
        for (const item of plexResult.value) addItem(item);
      }
      if (plexSearchResult.status === "fulfilled") {
        for (const hub of plexSearchResult.value) {
          for (const item of hub.Metadata ?? []) addItem(item);
        }
      }
      if (plexResult.status === "rejected" && plexSearchResult.status === "rejected") {
        const reason: unknown = plexResult.reason;
        setError(reason instanceof Error ? reason.message : "Failed to load server media");
      }

      itemsRef.current = found;
      setItems(found);
      setPrimaryDone(true);
      setIsLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [serverUri, serverToken, actorName]);

  // Second pass: title cross-reference. Keyed on the joined title list so a
  // new array identity with the same titles does not re-run it.
  const extraKey = extraTitlesReady ? extraTitles.join("\u0000") : "";
  useEffect(() => {
    if (!serverUri || !serverToken || !primaryDone || !extraKey) return;
    let cancelled = false;

    const known = new Set(itemsRef.current.map((i) => i.title.toLowerCase()));
    const missing = [...new Set(extraKey.split("\u0000"))].filter(
      (t) => t && !known.has(t.toLowerCase()),
    );
    if (missing.length === 0) return;

    (async () => {
      const searches = await Promise.allSettled(
        missing.map((t) => searchLibrary(serverUri, serverToken, t, 5)),
      );
      if (cancelled) return;

      const seen = new Set(itemsRef.current.map((i) => i.ratingKey));
      const added: PlexMediaItem[] = [];
      searches.forEach((result, i) => {
        if (result.status !== "fulfilled") return;
        const want = missing[i]!.toLowerCase();
        for (const hub of result.value) {
          for (const item of hub.Metadata ?? []) {
            if (
              item.title.toLowerCase() === want &&
              (item.type === "movie" || item.type === "show") &&
              !seen.has(item.ratingKey)
            ) {
              seen.add(item.ratingKey);
              added.push(item);
            }
          }
        }
      });
      if (added.length > 0) {
        itemsRef.current = [...itemsRef.current, ...added];
        setItems(itemsRef.current);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [serverUri, serverToken, primaryDone, extraKey]);

  const derived = useMemo(() => {
    const serverItemMap = new Map<string, PlexMediaItem>();
    const serverIdMap = new Map<string, PlexMediaItem>();
    for (const item of items) {
      serverItemMap.set(item.title.toLowerCase(), item);
      const id = plexIdFromGuid(item.guid);
      if (id) serverIdMap.set(id, item);
    }
    return {
      movies: items.filter((i) => i.type === "movie").sort(byYear),
      shows: items.filter((i) => i.type === "show").sort(byYear),
      serverItemMap,
      serverIdMap,
    };
  }, [items]);
  const { movies, shows, serverItemMap, serverIdMap } = derived;

  return { movies, shows, serverItemMap, serverIdMap, isLoading, error };
}
