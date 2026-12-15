/**
 * Hook for the Fix Match dialog — manages search state and API calls
 * for matching library items to the correct metadata.
 */

import { useState, useCallback, useEffect, useRef } from "react";
import { useAuth } from "./useAuth";
import {
  searchMatches,
  searchMatchByImdb,
  applyMatchAndResolve,
  type AppliedMatch,
  getAgentForType,
  fetchMatchCast,
  isCastLookupGuid,
  orderMatchResults,
} from "../services/plex-match";
import { cacheInvalidate } from "../services/api-cache";
import type { PlexSearchResult } from "../types/fix-match";

/** Concurrent cast lookups against Plex's metadata provider. */
const CAST_LOOKUP_CONCURRENCY = 4;

export interface UseFixMatchResult {
  searchResults: PlexSearchResult[];
  isSearching: boolean;
  searchError: string | null;
  isApplying: boolean;
  applyError: string | null;
  /**
   * First cast members per candidate guid, filled in after the results
   * render. Missing key = still loading; `null` = unavailable (omit line).
   */
  castByGuid: Readonly<Record<string, string[] | null>>;

  /** Search for matches by title (and optional year). */
  search: (title: string, year?: string, mediaType?: string) => Promise<void>;

  /** Search for matches by IMDb ID. */
  searchByImdb: (imdbId: string, mediaType?: string) => Promise<void>;

  /**
   * Apply a selected match and refresh metadata.
   * Returns the destination on success, null on failure or a duplicate submit.
   */
  applyMatch: (
    guid: string,
    name: string,
    year?: number,
  ) => Promise<AppliedMatch | null>;

  /** Clear search results and errors. */
  reset: () => void;
}

export function useFixMatch(ratingKey: string): UseFixMatchResult {
  const { server, authToken } = useAuth();
  const [searchResults, setSearchResults] = useState<PlexSearchResult[]>([]);
  const [isSearching, setIsSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [isApplying, setIsApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [castByGuid, setCastByGuid] = useState<Record<string, string[] | null>>({});
  const submitted = useRef(false);
  const authTokenRef = useRef(authToken);
  authTokenRef.current = authToken;

  // Fill in cast for each candidate without blocking or reordering the list.
  // A few lookups at a time; results are cached per guid in the service.
  useEffect(() => {
    setCastByGuid({});
    const guids = [...new Set(searchResults.map((r) => r.guid))];
    if (guids.length === 0) return;
    const controller = new AbortController();
    const unavailable: Record<string, null> = {};
    const queue: string[] = [];
    for (const g of guids) {
      if (isCastLookupGuid(g)) queue.push(g);
      else unavailable[g] = null;
    }
    if (Object.keys(unavailable).length > 0) setCastByGuid(unavailable);
    const worker = async () => {
      for (let g = queue.shift(); g !== undefined; g = queue.shift()) {
        const cast = await fetchMatchCast(g, authTokenRef.current, controller.signal);
        if (controller.signal.aborted) return;
        const guid = g;
        setCastByGuid((prev) => ({ ...prev, [guid]: cast && cast.length > 0 ? cast : null }));
      }
    };
    for (let i = 0; i < CAST_LOOKUP_CONCURRENCY; i++) void worker();
    return () => controller.abort();
  }, [searchResults]);

  const search = useCallback(
    async (title: string, year?: string, mediaType?: string) => {
      if (!server) return;
      setIsSearching(true);
      setSearchError(null);
      setSearchResults([]);

      try {
        const agent = mediaType ? getAgentForType(mediaType) : undefined;
        const results = await searchMatches(
          server.uri,
          server.accessToken,
          ratingKey,
          title,
          year,
          agent,
        );
        setSearchResults(orderMatchResults(results, title));
      } catch (err) {
        setSearchError(
          err instanceof Error ? err.message : "Search failed",
        );
      } finally {
        setIsSearching(false);
      }
    },
    [server, ratingKey],
  );

  const searchByImdb = useCallback(
    async (imdbId: string, mediaType?: string) => {
      if (!server) return;
      setIsSearching(true);
      setSearchError(null);
      setSearchResults([]);

      try {
        const agent = mediaType ? getAgentForType(mediaType) : undefined;
        const results = await searchMatchByImdb(
          server.uri,
          server.accessToken,
          ratingKey,
          imdbId,
          agent,
        );
        setSearchResults(results);
      } catch (err) {
        setSearchError(
          err instanceof Error ? err.message : "IMDb search failed",
        );
      } finally {
        setIsSearching(false);
      }
    },
    [server, ratingKey],
  );

  const applyMatch = useCallback(
    async (guid: string, name: string, year?: number): Promise<AppliedMatch | null> => {
      if (!server || submitted.current) return null;
      submitted.current = true;
      setIsApplying(true);
      setApplyError(null);

      try {
        const destination = await applyMatchAndResolve(
          server.uri,
          server.accessToken,
          ratingKey,
          guid,
          name,
          year,
        );

        cacheInvalidate(`item-detail:${server.uri}:${ratingKey}`);
        if (destination.ratingKey) cacheInvalidate(`item-detail:${server.uri}:${destination.ratingKey}`);
        return destination;
      } catch (err) {
        setApplyError(
          err instanceof Error ? err.message : "Failed to apply match",
        );
        submitted.current = false;
        return null;
      } finally {
        setIsApplying(false);
      }
    },
    [server, ratingKey],
  );

  const reset = useCallback(() => {
    setSearchResults([]);
    setSearchError(null);
    setApplyError(null);
  }, []);

  return {
    searchResults,
    isSearching,
    searchError,
    isApplying,
    applyError,
    castByGuid,
    search,
    searchByImdb,
    applyMatch,
    reset,
  };
}
