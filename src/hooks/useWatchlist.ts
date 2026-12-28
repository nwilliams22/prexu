import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  ensureWatchlist,
  getWatchlistState,
  isOnWatchlist,
  subscribeWatchlist,
  type WatchlistState,
} from "../services/watchlist-store";

/** The whole watchlist, refreshed on mount if it is not fresh. */
export function useWatchlist(): WatchlistState {
  const state = useSyncExternalStore(subscribeWatchlist, getWatchlistState);
  useEffect(() => ensureWatchlist(), []);
  return state;
}

/** True once it is known what is on the list, so a button can say which way it goes. */
export function useWatchlistReady(): boolean {
  return useSyncExternalStore(subscribeWatchlist, () => getWatchlistState().status === "ready");
}

export type WatchlistMembership = "unknown" | "on" | "off" | "on-pending" | "off-pending";

/** One title's state. A string, so a subscriber re-renders only when it changes. */
export function useWatchlistMembership(id: string | undefined): WatchlistMembership {
  const snapshot = useCallback((): WatchlistMembership => {
    const { status, pending } = getWatchlistState();
    if (!id || status !== "ready") return "unknown";
    const on = isOnWatchlist(id);
    if (pending.has(id)) return on ? "on-pending" : "off-pending";
    return on ? "on" : "off";
  }, [id]);
  return useSyncExternalStore(subscribeWatchlist, snapshot);
}
