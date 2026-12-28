import { useEffect } from "react";
import { useAuth } from "../hooks/useAuth";
import { useToast } from "../hooks/useToast";
import { clearServerMatches } from "../hooks/useServerMatches";
import { onWatchlistNotice, setWatchlistAccount } from "../services/watchlist-store";

/** Points the watchlist store at the signed-in account and shows its messages. */
export function WatchlistSync() {
  const { authToken } = useAuth();
  const { toast } = useToast();

  useEffect(() => {
    clearServerMatches();
    setWatchlistAccount(authToken);
  }, [authToken]);

  useEffect(
    () => onWatchlistNotice(({ message, variant }) => toast(message, variant)),
    [toast],
  );

  return null;
}
