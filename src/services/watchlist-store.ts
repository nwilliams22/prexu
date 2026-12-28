/**
 * App-wide watchlist state, shared by the Watchlist page and every add/remove
 * button. A plain store rather than a React context: hundreds of poster cards
 * can each subscribe to "is this id on the list" and only the one that changed
 * re-renders. `WatchlistSync` feeds it the signed-in account.
 */

import { getWatchlist, setOnWatchlist, type WatchlistEntry } from "./plex-watchlist";
import { logger } from "./logger";

export interface WatchlistState {
  /** "ready" also while a later refresh runs or after one fails. */
  status: "idle" | "loading" | "ready" | "error";
  entries: readonly WatchlistEntry[];
  error: string | null;
  /** Ids with a change in flight. */
  pending: ReadonlySet<string>;
}

/** Keeps the first load clear of the launch-time requests. */
const FIRST_LOAD_DELAY_MS = 1500;
const RETRY_DELAY_MS = 60_000;
const STALE_MS = 30_000;
/** How long a change made here outranks what Plex lists, which can lag. */
const RECENT_CHANGE_MS = 120_000;

const EMPTY: WatchlistState = { status: "idle", entries: [], error: null, pending: new Set() };

let state = EMPTY;
let ids = new Set<string>();
let account: string | null = null;
/** Bumped on every account change so late responses for the old one are dropped. */
let generation = 0;
let loadedAt = 0;
let inflight: Promise<void> | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let recent = new Map<string, { entry: WatchlistEntry | null; at: number }>();

const listeners = new Set<() => void>();
type Notice = { message: string; variant: "success" | "error" };
const noticeListeners = new Set<(notice: Notice) => void>();

function setState(patch: Partial<WatchlistState>) {
  state = { ...state, ...patch };
  if (patch.entries) ids = new Set(patch.entries.map((e) => e.id));
  for (const listener of listeners) listener();
}

function notify(notice: Notice) {
  for (const listener of noticeListeners) listener(notice);
}

function schedule(delay: number) {
  clearTimeout(timer);
  timer = setTimeout(() => void refreshWatchlist(), delay);
}

function withRecentChanges(fetched: WatchlistEntry[]): WatchlistEntry[] {
  const now = Date.now();
  let result = fetched;
  for (const [id, change] of recent) {
    if (now - change.at > RECENT_CHANGE_MS) recent.delete(id);
    else if (!change.entry) result = result.filter((e) => e.id !== id);
    else if (!result.some((e) => e.id === id)) result = [change.entry, ...result];
  }
  return result;
}

export function getWatchlistState(): WatchlistState {
  return state;
}

export function subscribeWatchlist(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Outcome messages for the user; shown as toasts by WatchlistSync. */
export function onWatchlistNotice(listener: (notice: Notice) => void): () => void {
  noticeListeners.add(listener);
  return () => noticeListeners.delete(listener);
}

export function isOnWatchlist(id: string): boolean {
  return ids.has(id);
}

/** Switch to an account's watchlist, or null when signed out. */
export function setWatchlistAccount(token: string | null): void {
  if (token === account) return;
  account = token;
  generation++;
  inflight = null;
  loadedAt = 0;
  recent = new Map();
  clearTimeout(timer);
  setState({ ...EMPTY, entries: [] });
  if (token) schedule(FIRST_LOAD_DELAY_MS);
}

/** Fetch the list now. A failed refresh keeps the list already shown. */
export function refreshWatchlist(): Promise<void> {
  if (!account) return Promise.resolve();
  if (inflight) return inflight;
  clearTimeout(timer);
  const token = account;
  const mine = generation;
  if (state.status !== "ready") setState({ status: "loading", error: null });
  const run = (async () => {
    try {
      const fetched = await getWatchlist(token);
      if (mine !== generation) return;
      loadedAt = Date.now();
      setState({ status: "ready", entries: withRecentChanges(fetched), error: null });
    } catch (err) {
      if (mine !== generation) return;
      const message = err instanceof Error ? err.message : "Plex could not load your watchlist.";
      logger.warn("watchlist", "load failed", { error: message });
      if (state.status !== "ready") setState({ status: "error", error: message });
      schedule(RETRY_DELAY_MS);
    } finally {
      if (mine === generation) inflight = null;
    }
  })();
  inflight = run;
  return run;
}

/** Load the list if it is missing or not fresh, e.g. when its page opens. */
export function ensureWatchlist(): void {
  if (state.status !== "ready" || Date.now() - loadedAt > STALE_MS) void refreshWatchlist();
}

/** Add the title if it is not listed, otherwise remove it. */
export async function toggleWatchlist(target: WatchlistEntry): Promise<void> {
  const { id, title } = target;
  if (!account || state.status !== "ready" || state.pending.has(id)) return;
  const mine = generation;
  const add = !ids.has(id);
  setState({ pending: new Set(state.pending).add(id) });
  const settle = () => {
    const pending = new Set(state.pending);
    pending.delete(id);
    return pending;
  };
  try {
    await setOnWatchlist(account, id, add);
    if (mine !== generation) return;
    recent.set(id, { entry: add ? target : null, at: Date.now() });
    const others = state.entries.filter((e) => e.id !== id);
    setState({ pending: settle(), entries: add ? [target, ...others] : others });
    notify({
      message: add ? `Added ${title} to your Watchlist` : `Removed ${title} from your Watchlist`,
      variant: "success",
    });
  } catch (err) {
    if (mine !== generation) return;
    logger.warn("watchlist", "change failed", {
      add,
      error: err instanceof Error ? err.message : String(err),
    });
    setState({ pending: settle() });
    notify({ message: `Could not update your Watchlist. ${title} was not ${add ? "added" : "removed"}.`, variant: "error" });
  }
}
