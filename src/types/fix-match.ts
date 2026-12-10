/**
 * Types for Plex match/fix metadata API responses.
 */

export interface PlexSearchResult {
  guid: string;
  name: string;
  year: number;
  /** Match confidence 0–100, or null when the server sent none. Plex sends an
   *  integer percent, older agents a 0–1 fraction, some agents nothing. */
  score: number | null;
  summary?: string;
  lifespanEnded?: boolean;
  thumb?: string;
}

export interface PlexMatchSearchResponse {
  MediaContainer: {
    size: number;
    SearchResult?: (Omit<PlexSearchResult, "score"> & { score?: number | string | null })[];
  };
}
