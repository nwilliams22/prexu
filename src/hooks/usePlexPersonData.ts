import { useEffect, useState } from "react";
import {
  findPlexPersonId,
  getPlexPersonDetail,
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
        const id = await findPlexPersonId(authToken, actorName);
        if (cancelled || !id) return;
        // Detail and credits both need only the id: fetch them together
        // rather than one after the other (BAD-712 — on a cold plex.tv cache
        // each discover request measured 90-590 ms). Each commits as it lands.
        const detail = getPlexPersonDetail(authToken, id, actorName).then((p) => {
          if (!cancelled) setPerson(p);
        });
        const credits = getPlexPersonCredits(authToken, id).then((c) => {
          if (!cancelled) setCredits(c);
        });
        const [d, c] = await Promise.allSettled([detail, credits]);
        const failed = d.status === "rejected" ? d : c.status === "rejected" ? c : null;
        if (failed) throw failed.reason;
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
