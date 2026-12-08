import { useState, useEffect } from "react";
import {
  isTmdbAvailable,
  searchTmdbPerson,
  getTmdbPersonDetail,
  getTmdbPersonCredits,
  type TmdbPersonDetail,
  type TmdbCreditEntry,
} from "../services/tmdb";

export interface TmdbPersonData {
  personDetail: TmdbPersonDetail | null;
  credits: TmdbCreditEntry[];
  knownFor: TmdbCreditEntry[];
  isLoading: boolean;
  /** True when the relay or its TMDb key is missing, or a TMDb call failed.
   *  TMDb is an optional enhancement, so this never blocks the page. */
  unavailable: boolean;
}

/**
 * Fetch TMDb person detail and credits for a given actor name.
 * Builds a "Known For" list from the top credits by popularity.
 */
export function useTmdbPersonData(actorName: string | undefined): TmdbPersonData {
  const [personDetail, setPersonDetail] = useState<TmdbPersonDetail | null>(null);
  const [credits, setCredits] = useState<TmdbCreditEntry[]>([]);
  const [knownFor, setKnownFor] = useState<TmdbCreditEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [unavailable, setUnavailable] = useState(false);

  useEffect(() => {
    if (!actorName) return;
    let cancelled = false;

    (async () => {
      setIsLoading(true);
      setUnavailable(false);

      try {
        if (!(await isTmdbAvailable())) {
          if (!cancelled) setUnavailable(true);
          return;
        }
        const person = await searchTmdbPerson(actorName);
        if (!person || cancelled) {
          if (!cancelled) setIsLoading(false);
          return;
        }

        const [detail, creds] = await Promise.all([
          getTmdbPersonDetail(person.id),
          getTmdbPersonCredits(person.id),
        ]);

        if (cancelled) return;

        if (detail) setPersonDetail(detail);

        if (creds.length > 0) {
          setCredits(creds);

          // Build "Known For" -- top entries by popularity, deduped
          const seen = new Set<number>();
          const knownForList: TmdbCreditEntry[] = [];
          const sorted = [...creds]
            .filter((c) => c.character && !c.character.includes("Self"))
            .sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0));

          for (const c of sorted) {
            if (seen.has(c.id)) continue;
            seen.add(c.id);
            knownForList.push(c);
            if (knownForList.length >= 15) break;
          }
          setKnownFor(knownForList);
        }
      } catch {
        // relayFetch already logged the (redacted) request; the page just
        // hides the TMDb extras.
        if (!cancelled) setUnavailable(true);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [actorName]);

  return { personDetail, credits, knownFor, isLoading, unavailable };
}
