import { useEffect, useState } from "react";
import {
  getPlexPersonByName,
  getPlexPersonCredits,
  logPlexPersonFailure,
  type PlexPerson,
  type PlexPersonCredit,
} from "../services/plex-people";

export interface PlexPersonData {
  person: PlexPerson | null;
  credits: PlexPersonCredit[];
  isLoading: boolean;
}

/**
 * Bio, photo, birth details and filmography from Plex's own metadata
 * provider. Failures are logged and leave the fields empty; the page still
 * renders the on-server rows.
 */
export function usePlexPersonData(
  authToken: string | null | undefined,
  actorName: string | undefined,
): PlexPersonData {
  const [person, setPerson] = useState<PlexPerson | null>(null);
  const [credits, setCredits] = useState<PlexPersonCredit[]>([]);
  const [isLoading, setIsLoading] = useState(Boolean(authToken && actorName));

  useEffect(() => {
    if (!authToken || !actorName) {
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    setPerson(null);
    setCredits([]);
    setIsLoading(true);

    (async () => {
      try {
        const p = await getPlexPersonByName(authToken, actorName);
        if (cancelled) return;
        setPerson(p);
        if (p) {
          const c = await getPlexPersonCredits(authToken, p.id);
          if (!cancelled) setCredits(c);
        }
      } catch (err) {
        if (!cancelled) logPlexPersonFailure(actorName, err);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [authToken, actorName]);

  return { person, credits, isLoading };
}
