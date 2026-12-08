/**
 * Visual effects store and hooks (prexu-6blw.3).
 *
 * A small module-level store so every screen — including the sign-in pages
 * outside AppProviders — reads the same effective switches. The decisions are
 * the pure functions in services/visual-effects.ts; this file only holds the
 * state, persists it on the device and mirrors it onto <html> as
 * `data-fx-*` attributes for styles.css.
 *
 * `VisualEffectsController` feeds it the hardware first guess and the in-use
 * choppiness verdict. Settings (BAD-666) calls `setEffectsLevel` /
 * `setEffectSwitch`.
 */

import { useSyncExternalStore } from "react";
import { logger } from "../services/logger";
import {
  applyChoppinessVerdict,
  applyEffectsToDocument,
  chooseLevel,
  chooseSwitch,
  loadStoredEffects,
  OS_REDUCE_MOTION_QUERY,
  osPrefersReducedMotion,
  resolveEffects,
  saveStoredEffects,
  shouldMonitorChoppiness,
  type AutoGuess,
  type EffectSwitchName,
  type EffectSwitches,
  type EffectsLevel,
  type StoredEffects,
} from "../services/visual-effects";

export interface VisualEffectsState {
  stored: StoredEffects;
  guess: AutoGuess | null;
  osReduceMotion: boolean;
  switches: EffectSwitches;
  /** What Auto resolves to right now (or the chosen level). */
  base: "full" | "reduced";
  /** The choppiness monitor may run. */
  monitorChoppiness: boolean;
}

let state: VisualEffectsState | null = null;
const listeners = new Set<() => void>();
let mediaCleanup: (() => void) | null = null;

function build(stored: StoredEffects, guess: AutoGuess | null, osReduceMotion: boolean): VisualEffectsState {
  const resolved = resolveEffects({ stored, guess, osReduceMotion });
  return {
    stored,
    guess,
    osReduceMotion,
    switches: resolved.switches,
    base: resolved.base,
    monitorChoppiness: shouldMonitorChoppiness(stored, resolved),
  };
}

function ensureState(): VisualEffectsState {
  if (state) return state;
  state = build(loadStoredEffects(), null, osPrefersReducedMotion());
  applyEffectsToDocument(state.switches);
  watchOsReduceMotion();
  return state;
}

function watchOsReduceMotion() {
  if (mediaCleanup || typeof window === "undefined" || typeof window.matchMedia !== "function") return;
  try {
    const mql = window.matchMedia(OS_REDUCE_MOTION_QUERY);
    const handler = (e: { matches: boolean }) => setOsReduceMotion(e.matches);
    mql.addEventListener?.("change", handler as (e: MediaQueryListEvent) => void);
    mediaCleanup = () => mql.removeEventListener?.("change", handler as (e: MediaQueryListEvent) => void);
  } catch {
    // No media query support: OS reduce-motion stays as first read.
  }
}

function commit(next: VisualEffectsState, persist: boolean) {
  const prev = state;
  state = next;
  if (persist) saveStoredEffects(next.stored);
  const changed =
    !prev || (Object.keys(next.switches) as EffectSwitchName[]).some((k) => prev.switches[k] !== next.switches[k]);
  if (changed) {
    applyEffectsToDocument(next.switches);
    void logger.info("ui:effects", "visual effects applied", {
      level: next.stored.level,
      base: next.base,
      ...next.switches,
    });
  }
  for (const l of listeners) l();
}

/** Apply the stored level to <html> before first render (no flash). */
export function initVisualEffects(): VisualEffectsState {
  return ensureState();
}

export function getVisualEffectsState(): VisualEffectsState {
  return ensureState();
}

export function subscribeVisualEffects(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The Auto first guess arrived (hardware hints). Remembered for the next launch. */
export function setAutoGuess(guess: AutoGuess): void {
  const s = ensureState();
  const stored = s.stored.lastGuess === guess.level ? s.stored : { ...s.stored, lastGuess: guess.level };
  commit(build(stored, guess, s.osReduceMotion), stored !== s.stored);
}

export function setOsReduceMotion(reduce: boolean): void {
  const s = ensureState();
  if (s.osReduceMotion === reduce) return;
  commit(build(s.stored, s.guess, reduce), false);
}

/** User choice: Auto / Full / Reduced. Never overridden afterwards. */
export function setEffectsLevel(level: EffectsLevel): void {
  const s = ensureState();
  void logger.info("ui:effects", "user chose visual effects level", { level });
  commit(build(chooseLevel(s.stored, level), s.guess, s.osReduceMotion), true);
}

/** User choice for one switch. Never overridden afterwards. */
export function setEffectSwitch(name: EffectSwitchName, on: boolean): void {
  const s = ensureState();
  void logger.info("ui:effects", "user chose visual effect switch", { name, on });
  commit(build(chooseSwitch(s.stored, name, on), s.guess, s.osReduceMotion), true);
}

/**
 * Sustained choppiness was measured. Switches Auto to Reduced (remembered
 * across restarts) unless the user has chosen. Returns `true` when the one-time
 * message should be shown now.
 */
export function reportSustainedChoppiness(): boolean {
  const s = ensureState();
  const stored = applyChoppinessVerdict(s.stored);
  if (stored === s.stored) return false;
  const showNotice = !stored.noticeShown && !stored.userChose;
  const next = { ...stored, noticeShown: stored.noticeShown || showNotice };
  commit(build(next, s.guess, s.osReduceMotion), true);
  return showNotice;
}

export function useVisualEffects(): VisualEffectsState {
  return useSyncExternalStore(subscribeVisualEffects, getVisualEffectsState, getVisualEffectsState);
}

/** Test-only: forget all in-memory state (storage is left to the test). */
export function resetVisualEffectsForTests(): void {
  mediaCleanup?.();
  mediaCleanup = null;
  state = null;
  listeners.clear();
}
