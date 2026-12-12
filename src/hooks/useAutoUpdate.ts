/**
 * Auto-update hook — checks for app updates using the Tauri updater plugin
 * and exposes update state to the UI.
 *
 * The state lives in one module-level store shared by every caller (App's
 * splash Installing view, the sidebar UpdateNotification and BottomNav's
 * badge). Each caller used to own a private copy, so an install started from
 * the sidebar never reached the splash, and every mounted caller ran its own
 * check schedule. Now one schedule runs while at least one caller is mounted,
 * and an install started anywhere is visible everywhere.
 */

import { useSyncExternalStore } from "react";
import { logger } from "../services/logger";

export interface AutoUpdateState {
  /** Whether a check is in progress */
  checking: boolean;
  /** Whether an update is available and ready to install */
  updateAvailable: boolean;
  /** The version string of the available update, if any */
  updateVersion: string | null;
  /** Download progress (0–100), null when not downloading */
  downloadProgress: number | null;
  /** Whether the update is currently being downloaded/installed */
  installing: boolean;
  /** Install the pending update (downloads + restarts) */
  installUpdate: () => Promise<void>;
}

type Snapshot = Omit<AutoUpdateState, "installUpdate">;

/** Delay before the first check after launch (non-blocking). */
export const INITIAL_CHECK_DELAY_MS = 3000;
/** Re-check period while the app is open. */
export const CHECK_INTERVAL_MS = 15 * 60 * 1000;

interface PendingUpdate {
  version: string;
  downloadAndInstall: (
    onEvent: (event: { event: string; data?: Record<string, number> }) => void,
  ) => Promise<void>;
}

const INITIAL: Snapshot = {
  checking: false,
  updateAvailable: false,
  updateVersion: null,
  downloadProgress: null,
  installing: false,
};

let snapshot: Snapshot = INITIAL;
let pendingUpdate: PendingUpdate | null = null;
let checkInFlight = false;
const listeners = new Set<() => void>();
let initialTimer: ReturnType<typeof setTimeout> | null = null;
let intervalTimer: ReturnType<typeof setInterval> | null = null;

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

function setSnapshot(patch: Partial<Snapshot>) {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

async function checkForUpdates(trigger: "launch" | "interval"): Promise<void> {
  // One check at a time, and none while an install is under way.
  if (checkInFlight || snapshot.installing) return;
  checkInFlight = true;
  logger.info("updater", "check started", { trigger });
  try {
    const { check } = await import("@tauri-apps/plugin-updater");
    setSnapshot({ checking: true });
    const update = (await check()) as PendingUpdate | null;
    if (update) {
      pendingUpdate = update;
      setSnapshot({ updateAvailable: true, updateVersion: update.version });
      logger.info("updater", "update available", { version: update.version });
    } else {
      logger.debug("updater", "no update available");
    }
  } catch (err) {
    // Not critical — the next interval tries again.
    logger.warn("updater", "check failed", { error: String(err) });
  } finally {
    checkInFlight = false;
    setSnapshot({ checking: false });
  }
}

function startSchedule() {
  if (!isTauriRuntime() || initialTimer !== null || intervalTimer !== null) return;
  initialTimer = setTimeout(() => {
    initialTimer = null;
    void checkForUpdates("launch");
  }, INITIAL_CHECK_DELAY_MS);
  intervalTimer = setInterval(() => void checkForUpdates("interval"), CHECK_INTERVAL_MS);
}

function stopSchedule() {
  if (initialTimer !== null) clearTimeout(initialTimer);
  if (intervalTimer !== null) clearInterval(intervalTimer);
  initialTimer = null;
  intervalTimer = null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) startSchedule();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) stopSchedule();
  };
}

function getSnapshot(): Snapshot {
  return snapshot;
}

async function installUpdate(): Promise<void> {
  const update = pendingUpdate;
  if (!update || snapshot.installing) return;

  logger.info("updater", "install started", { version: update.version });
  setSnapshot({ installing: true, downloadProgress: 0 });

  let downloaded = 0;
  let contentLength = 0;

  try {
    await update.downloadAndInstall((event) => {
      if (event.event === "Started" && event.data?.contentLength) {
        contentLength = event.data.contentLength;
      } else if (event.event === "Progress" && event.data?.chunkLength) {
        downloaded += event.data.chunkLength;
        if (contentLength > 0) {
          const pct = Math.min(100, Math.round((downloaded / contentLength) * 100));
          if (pct !== snapshot.downloadProgress) setSnapshot({ downloadProgress: pct });
        }
      }
    });
    logger.info("updater", "install finished", { version: update.version });
  } catch (err) {
    // Without this the splash and the sidebar would stay on "Installing"
    // forever after a failed download or a bad signature.
    logger.error("updater", "install failed", { version: update.version, error: String(err) });
  } finally {
    // The app normally restarts after a successful install, so this only
    // runs visibly when the install failed.
    setSnapshot({ installing: false, downloadProgress: null });
  }
}

export function useAutoUpdate(): AutoUpdateState {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { ...state, installUpdate };
}

/** Test-only: drop all shared state and timers. */
export function __resetAutoUpdateStoreForTests(): void {
  stopSchedule();
  listeners.clear();
  snapshot = INITIAL;
  pendingUpdate = null;
  checkInFlight = false;
}
