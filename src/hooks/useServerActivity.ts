/**
 * Server activity context — connects to the Plex server's WebSocket
 * notification endpoint for real-time activity, session, and library
 * updates.  Falls back to REST polling when the WebSocket is unavailable.
 *
 * Real-time (WebSocket):
 *  - Activity started/updated → upsert in activities list, show spinner
 *  - Activity ended → remove from list, increment completionCounter
 *  - Timeline change → debounced completionCounter increment (library updated)
 *  - Playing state change → re-fetch sessions
 *
 * Fallback (polling):
 *  - Every 30 s fetch /activities + /status/sessions
 *
 * Exposes a `completionCounter` that increments whenever an activity
 * finishes or library content changes, so the dashboard auto-refreshes.
 *
 * Per-item scanning state is held in an external ScanningStore so poster
 * cards can subscribe narrowly via `useIsScanning(ratingKey)` instead of
 * re-rendering on every context value change (prexu-bgz.15).
 */

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useAuth } from "./useAuth";
import { logger } from "../services/logger";
import {
  getActivities,
  getActiveSessions,
  getNotificationUrl,
  toArray,
  type PlexActivity,
  type PlexSession,
  type PlexActivityNotification,
  type PlexTimelineEntry,
  type PlexNotificationContainer,
} from "../services/plex-activity";

// ── Public interface ──

export interface ServerActivityValue {
  /** Current running activities (scans, metadata updates, etc.) */
  activities: PlexActivity[];
  /** Current playback sessions */
  sessions: PlexSession[];
  /** Whether any activity is currently running */
  isActive: boolean;
  /** Increments whenever an activity finishes — use as a refresh trigger */
  completionCounter: number;
  /** Item ratingKeys currently being scanned/updated (from timeline notifications) */
  scanningIds: ReadonlySet<string>;
}

const EMPTY_SET: ReadonlySet<string> = new Set();

const defaultValue: ServerActivityValue = {
  activities: [],
  sessions: [],
  isActive: false,
  completionCounter: 0,
  scanningIds: EMPTY_SET,
};

const ServerActivityContext = createContext<ServerActivityValue>(defaultValue);

export function useServerActivity(): ServerActivityValue {
  return useContext(ServerActivityContext);
}

// ── Scanning-ID store (per-key subscriptions) ──
//
// scanningIds churns on every timeline notification and TTL expiry. If
// poster cards read it through the main context, EVERY mounted card
// re-renders on any scanning change (prexu-bgz.15). Instead the ids live
// in a small external store; `useIsScanning(ratingKey)` subscribes via
// useSyncExternalStore with a per-key boolean snapshot, so a card only
// re-renders when ITS OWN scanning state flips.

export interface ScanningStore {
  /** Subscribe to scanning-set changes. Returns an unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
  /** Immutable snapshot of the ratingKeys currently being scanned. */
  getSnapshot: () => ReadonlySet<string>;
  /** Add an id to the scanning set (no-op + no notify if already present). */
  add: (id: string) => void;
  /** Remove an id from the scanning set (no-op + no notify if absent). */
  remove: (id: string) => void;
  /** Remove all ids (no notify if already empty). */
  clear: () => void;
}

export function createScanningStore(): ScanningStore {
  let snapshot: ReadonlySet<string> = EMPTY_SET;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => snapshot,
    add(id) {
      if (snapshot.has(id)) return;
      const next = new Set(snapshot);
      next.add(id);
      snapshot = next;
      logger.trace("activity", "scanning id added", { id, count: next.size });
      emit();
    },
    remove(id) {
      if (!snapshot.has(id)) return;
      const next = new Set(snapshot);
      next.delete(id);
      snapshot = next.size === 0 ? EMPTY_SET : next;
      logger.trace("activity", "scanning id removed", {
        id,
        count: snapshot.size,
      });
      emit();
    },
    clear() {
      if (snapshot.size === 0) return;
      snapshot = EMPTY_SET;
      logger.trace("activity", "scanning ids cleared");
      emit();
    },
  };
}

/** Inert store used when no provider is mounted (e.g. bare component tests). */
const noopScanningStore: ScanningStore = {
  subscribe: () => () => {},
  getSnapshot: () => EMPTY_SET,
  add: () => {},
  remove: () => {},
  clear: () => {},
};

const ScanningStoreContext = createContext<ScanningStore>(noopScanningStore);
export const ScanningStoreProvider = ScanningStoreContext.Provider;

// ── Completion-counter store (isolates counter-only consumers) ──
//
// completionCounter used to live in the same memoized context value as the
// fast-churning `sessions`/`activities` arrays (prexu-0szx.14). Any consumer
// that only reads completionCounter (e.g. useDashboard, which triggers a
// refresh whenever an activity finishes) still re-rendered on every session
// update, because useContext re-renders on ANY change to the provided value
// object, regardless of which fields the component actually destructures.
// Same fix as scanningIds: move the counter into its own external store so
// `useCompletionCounter()` only notifies subscribers when the counter itself
// changes.

export interface CompletionCounterStore {
  /** Subscribe to counter changes. Returns an unsubscribe function. */
  subscribe: (listener: () => void) => () => void;
  /** Immutable snapshot of the current counter value. */
  getSnapshot: () => number;
  /** Bump the counter and notify subscribers. */
  increment: () => void;
}

export function createCompletionCounterStore(): CompletionCounterStore {
  let count = 0;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => count,
    increment() {
      count += 1;
      logger.trace("activity", "completion counter incremented", { count });
      emit();
    },
  };
}

/** Inert store used when no provider is mounted (e.g. bare component tests). */
const noopCompletionCounterStore: CompletionCounterStore = {
  subscribe: () => () => {},
  getSnapshot: () => 0,
  increment: () => {},
};

const CompletionCounterStoreContext = createContext<CompletionCounterStore>(
  noopCompletionCounterStore,
);
export const CompletionCounterStoreProvider = CompletionCounterStoreContext.Provider;

/**
 * Narrow selector: the current completion counter, without subscribing to
 * sessions/activities churn. Use this instead of destructuring
 * `completionCounter` off `useServerActivity()` whenever that's the ONLY
 * field a consumer needs (prexu-0szx.14).
 */
export function useCompletionCounter(): number {
  const store = useContext(CompletionCounterStoreContext);
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}

/**
 * Narrow selector: is this ratingKey currently being scanned/updated?
 * Re-renders the caller ONLY when the boolean for this key flips —
 * unrelated scanning activity, session refetches, and activity progress
 * never touch it.
 */
export function useIsScanning(ratingKey: string | undefined): boolean {
  const store = useContext(ScanningStoreContext);
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(listener),
    [store],
  );
  const getSnapshot = useCallback(
    // Falsy key (undefined / "") never scans — mirrors the old
    // `ratingKey ? scanningIds.has(ratingKey) : false` check.
    () => (ratingKey ? store.getSnapshot().has(ratingKey) : false),
    [store, ratingKey],
  );
  return useSyncExternalStore(subscribe, getSnapshot);
}

// ── Provider hook ──

const POLL_FALLBACK_INTERVAL = 30_000; // 30 s — only used when WebSocket is down
const WS_RECONNECT_DELAY = 5_000;
const TIMELINE_DEBOUNCE_MS = 1_000; // debounce rapid timeline notifications
/**
 * How long an activity that reported 100% stays listed before it is treated as
 * finished. A running Plex task (butler tasks, loudness analysis) sends each
 * tick as a pair of updates, one at 100% for the step just done and one below
 * 100%. Dropping it at the first 100% flipped `isActive` several times a
 * second, which remounted the rail ring and restarted its spin every time, so
 * it looked stuck (BAD-722). A real end arrives as "ended" and is immediate.
 */
export const ACTIVITY_COMPLETE_GRACE_MS = 2_000;

/** Full provider state: context value plus the scanning/counter stores to provide. */
export interface ServerActivityState extends ServerActivityValue {
  scanningStore: ScanningStore;
  completionCounterStore: CompletionCounterStore;
}

export function useServerActivityState(): ServerActivityState {
  const { server } = useAuth();
  const [activities, setActivities] = useState<PlexActivity[]>([]);
  const [sessions, setSessions] = useState<PlexSession[]>([]);

  // Scanning ids live outside React state so poster cards can subscribe
  // per-key (see ScanningStore above). One store per provider instance.
  const scanningStoreRef = useRef<ScanningStore | null>(null);
  if (scanningStoreRef.current === null) {
    scanningStoreRef.current = createScanningStore();
  }
  const scanningStore = scanningStoreRef.current;

  // completionCounter lives outside React state too (see CompletionCounterStore
  // above) so counter-only consumers (useDashboard) don't subscribe to
  // sessions/activities churn (prexu-0szx.14). One store per provider instance.
  const completionCounterStoreRef = useRef<CompletionCounterStore | null>(null);
  if (completionCounterStoreRef.current === null) {
    completionCounterStoreRef.current = createCompletionCounterStore();
  }
  const completionCounterStore = completionCounterStoreRef.current;

  // Timers that drop an activity whose last update said 100% (see
  // ACTIVITY_COMPLETE_GRACE_MS), keyed by activity uuid.
  const completeTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  // Timers for auto-removing scanning IDs after a short TTL
  const scanTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const mountedRef = useRef(true);

  // ── WebSocket for real-time notifications ──

  useEffect(() => {
    if (!server) return;
    mountedRef.current = true;

    let ws: WebSocket | null = null;
    let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
    let timelineDebounce: ReturnType<typeof setTimeout> | null = null;
    let sessionDebounce: ReturnType<typeof setTimeout> | null = null;
    let intentionalClose = false;

    function connect() {
      if (!mountedRef.current) return;

      const url = getNotificationUrl(server!.uri, server!.accessToken);
      ws = new WebSocket(url);

      ws.onopen = () => {
        logger.info("activity", "WebSocket connected to Plex notifications");
        // Immediately fetch current state on connect
        fetchAll();
      };

      ws.onmessage = (event) => {
        try {
          const data = JSON.parse(event.data as string);
          const container = data?.NotificationContainer as
            | PlexNotificationContainer
            | undefined;
          if (!container) return;

          handleNotification(container);
        } catch (err) {
          logger.warn("activity", "WebSocket message parse error", err);
        }
      };

      ws.onclose = () => {
        if (!intentionalClose && mountedRef.current) {
          logger.info("activity", "WebSocket closed — reconnecting in 5 s");
          reconnectTimer = setTimeout(connect, WS_RECONNECT_DELAY);
        }
      };

      ws.onerror = () => {
        // onerror is always followed by onclose, reconnection happens there
      };
    }

    const completeTimers = completeTimersRef.current;
    function cancelComplete(uuid: string) {
      const timer = completeTimers.get(uuid);
      if (timer) {
        clearTimeout(timer);
        completeTimers.delete(uuid);
      }
    }
    function scheduleComplete(uuid: string) {
      if (completeTimers.has(uuid)) return;
      completeTimers.set(
        uuid,
        setTimeout(() => {
          completeTimers.delete(uuid);
          if (!mountedRef.current) return;
          logger.debug("activity", "activity finished at 100% with no further update", { uuid });
          setActivities((prev) => {
            const next = prev.filter((a) => a.uuid !== uuid);
            return next.length === prev.length ? prev : next;
          });
          completionCounterStore.increment();
        }, ACTIVITY_COMPLETE_GRACE_MS),
      );
    }

    function handleNotification(container: PlexNotificationContainer) {
      if (!mountedRef.current) return;

      switch (container.type) {
        case "activity": {
          const notifications = toArray<PlexActivityNotification>(
            container.ActivityNotification,
          );
          for (const notif of notifications) {
            if (notif.event === "ended") {
              // Remove finished activity and trigger dashboard refresh
              cancelComplete(notif.uuid);
              setActivities((prev) =>
                prev.filter((a) => a.uuid !== notif.uuid),
              );
              completionCounterStore.increment();
            } else {
              // started or updated
              const activity = notif.Activity;

              if (activity.progress >= 100) {
                // Maybe finished: Plex sometimes never sends "ended", but a
                // running task also reports 100% between steps. Keep the last
                // in-progress state and drop it only if nothing follows.
                scheduleComplete(activity.uuid);
              } else {
                cancelComplete(activity.uuid);
                setActivities((prev) => {
                  const idx = prev.findIndex(
                    (a) => a.uuid === activity.uuid,
                  );
                  if (idx >= 0) {
                    const updated = [...prev];
                    updated[idx] = activity;
                    return updated;
                  }
                  return [...prev, activity];
                });
              }
            }
          }
          break;
        }

        case "timeline": {
          // Library content changed (new items added/removed/updated).
          // Track which items are being scanned/updated.
          const entries = toArray<PlexTimelineEntry>(container.TimelineEntry);
          for (const entry of entries) {
            if (entry.itemID) {
              const id = String(entry.itemID);
              // Add to scanning set
              scanningStore.add(id);
              // Clear any existing timer for this ID and set a new one
              const existing = scanTimersRef.current.get(id);
              if (existing) clearTimeout(existing);
              scanTimersRef.current.set(
                id,
                setTimeout(() => {
                  if (mountedRef.current) {
                    scanningStore.remove(id);
                  }
                  scanTimersRef.current.delete(id);
                }, 3000),
              );
            }
          }
          // Debounce the completion counter for dashboard refresh
          if (timelineDebounce) clearTimeout(timelineDebounce);
          timelineDebounce = setTimeout(() => {
            if (mountedRef.current) {
              completionCounterStore.increment();
            }
          }, TIMELINE_DEBOUNCE_MS);
          break;
        }

        case "playing": {
          // Playback state changed — debounced session refetch
          if (sessionDebounce) clearTimeout(sessionDebounce);
          sessionDebounce = setTimeout(() => {
            if (mountedRef.current && server) {
              getActiveSessions(server.uri, server.accessToken).then(
                (sess) => {
                  if (mountedRef.current) setSessions(sess);
                },
              );
            }
          }, 500);
          break;
        }
      }
    }

    /** Fetch the full activity + session state (used on connect and as fallback). */
    async function fetchAll() {
      if (!server || !mountedRef.current) return;
      try {
        const [acts, sess] = await Promise.all([
          getActivities(server.uri, server.accessToken),
          getActiveSessions(server.uri, server.accessToken),
        ]);
        if (mountedRef.current) {
          // Filter out activities at 100% — Plex can return stale completed tasks
          setActivities(acts.filter((a) => a.progress < 100));
          setSessions(sess);
        }
      } catch (err) {
        logger.warn("activity", "fetchAll error", err);
      }
    }

    // Start WebSocket connection
    connect();

    // Fallback polling in case WebSocket drops or never connects
    const pollTimer = setInterval(() => {
      if (ws?.readyState !== WebSocket.OPEN) {
        fetchAll();
      }
    }, POLL_FALLBACK_INTERVAL);

    return () => {
      mountedRef.current = false;
      intentionalClose = true;
      clearInterval(pollTimer);
      if (reconnectTimer) clearTimeout(reconnectTimer);
      if (timelineDebounce) clearTimeout(timelineDebounce);
      if (sessionDebounce) clearTimeout(sessionDebounce);
      for (const timer of completeTimers.values()) clearTimeout(timer);
      completeTimers.clear();
      // Clean up scanning timers
      for (const timer of scanTimersRef.current.values()) clearTimeout(timer);
      scanTimersRef.current.clear();
      // Timers are gone, so ids would otherwise linger forever — drop them
      // (also clears stale scan overlays when switching servers).
      scanningStore.clear();
      if (ws) {
        ws.onclose = null; // prevent reconnection on intentional close
        ws.close();
      }
    };
  }, [server, scanningStore, completionCounterStore]);

  // Full-set view for legacy consumers reading scanningIds off the context.
  const scanningIds = useSyncExternalStore(
    scanningStore.subscribe,
    scanningStore.getSnapshot,
  );

  // Legacy view for consumers reading completionCounter off the full
  // context (ActivityPanel/ActivityButton don't need it, but the field
  // stays for API compatibility — prexu-0szx.14 consumers that want
  // ISOLATION from sessions/activities churn should use
  // useCompletionCounter() instead, see above).
  const completionCounter = useSyncExternalStore(
    completionCounterStore.subscribe,
    completionCounterStore.getSnapshot,
  );

  // Memoized so the context provider value is referentially stable across
  // renders that don't change any of its fields (prexu-bgz.15).
  return useMemo(
    () => ({
      activities,
      sessions,
      isActive: activities.length > 0,
      completionCounter,
      scanningIds,
      scanningStore,
      completionCounterStore,
    }),
    [activities, sessions, completionCounter, scanningIds, scanningStore, completionCounterStore],
  );
}

// Re-export for provider wrapper
export { ServerActivityContext };
export const ServerActivityProvider = ServerActivityContext.Provider;
