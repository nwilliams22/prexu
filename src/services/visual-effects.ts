/**
 * Visual effects levels (prexu-6blw.3).
 *
 * Three switches — animations, blur/transparency, large moving backdrops —
 * driven by one level: Auto (default), Full or Reduced. Reduced keeps the same
 * layout, art and colours; it swaps blur for solid panels, movement for simple
 * fades and moving backdrops for static ones. Nothing is hidden or removed.
 *
 * Everything in this module is pure apart from the small localStorage and
 * document-root helpers at the bottom. The hardware check stays on the device;
 * nothing here is sent anywhere.
 */

import { z } from "zod";
import type { HardwareHints } from "./hardware-hints";

export type EffectsLevel = "auto" | "full" | "reduced";
export type EffectSwitchName = "animations" | "blur" | "backdrops";
/** `true` = the full effect is on. */
export type EffectSwitches = Record<EffectSwitchName, boolean>;

export const EFFECT_SWITCH_NAMES: readonly EffectSwitchName[] = [
  "animations",
  "blur",
  "backdrops",
];

export const FULL_EFFECTS: EffectSwitches = { animations: true, blur: true, backdrops: true };
export const REDUCED_EFFECTS: EffectSwitches = { animations: false, blur: false, backdrops: false };

/**
 * Auto first-guess thresholds — the ONE place they live.
 *
 * Chosen against the BAD-639 low-end profile: 4 slow cores, 8 GB shared memory,
 * integrated graphics. A machine at that profile gets Full; anything below it
 * gets Reduced:
 * - software rendering (llvmpipe / WARP / no Metal device) is below integrated
 *   graphics, so it is Reduced regardless of cores or memory;
 * - fewer than 4 logical cores;
 * - less than ~7 GiB reported. An "8 GB" machine with integrated graphics
 *   reports roughly 7.3–7.8 GiB after the firmware/GPU carve-out, so the line
 *   sits below that rather than at exactly 8192 MiB.
 * Unknown (`null`) hints never count against the machine.
 */
export const AUTO_THRESHOLDS = {
  minLogicalCores: 4,
  minMemoryMb: 7 * 1024,
} as const;

export interface AutoGuessInput {
  hints: Pick<HardwareHints, "totalMemoryMb" | "logicalCores" | "gpuAccelerated"> | null;
  /** `navigator.hardwareConcurrency`; used when the native core count is unknown. */
  hardwareConcurrency?: number | null;
}

export interface AutoGuess {
  level: "full" | "reduced";
  /** Why Reduced was picked; empty for Full. */
  reasons: string[];
}

/** First guess for Auto. Pure: no benchmark, no I/O. */
export function guessAutoLevel(input: AutoGuessInput): AutoGuess {
  const reasons: string[] = [];
  const hints = input.hints;
  if (hints?.gpuAccelerated === false) reasons.push("software-rendering");
  const cores =
    hints?.logicalCores ??
    (input.hardwareConcurrency && input.hardwareConcurrency > 0 ? input.hardwareConcurrency : null);
  if (cores !== null && cores < AUTO_THRESHOLDS.minLogicalCores) reasons.push("few-cores");
  if (hints?.totalMemoryMb != null && hints.totalMemoryMb < AUTO_THRESHOLDS.minMemoryMb) {
    reasons.push("low-memory");
  }
  return { level: reasons.length > 0 ? "reduced" : "full", reasons };
}

/** Everything persisted on this device. */
export interface StoredEffects {
  level: EffectsLevel;
  /** Per-switch user overrides on top of the level. */
  overrides: Partial<EffectSwitches>;
  /** Auto was switched to Reduced by sustained choppiness. Never reset automatically. */
  autoReducedForChoppiness: boolean;
  /** The user has made a choice (level or switch). From then on, nothing is changed for them. */
  userChose: boolean;
  /** The one-time "Visual effects reduced" message has been shown. */
  noticeShown: boolean;
  /** Last first guess, so the next launch starts from it without waiting for hints. */
  lastGuess: "full" | "reduced" | null;
}

export const DEFAULT_STORED_EFFECTS: StoredEffects = {
  level: "auto",
  overrides: {},
  autoReducedForChoppiness: false,
  userChose: false,
  noticeShown: false,
  lastGuess: null,
};

export interface ResolveInput {
  stored: StoredEffects;
  /** Current first guess, or `null` while hints are not in yet. */
  guess: AutoGuess | null;
  /** OS reduce-motion (`prefers-reduced-motion` or the native hint). */
  osReduceMotion: boolean;
}

export interface ResolvedEffects {
  switches: EffectSwitches;
  /** What Auto currently means; equals the level when it is not Auto. */
  base: "full" | "reduced";
}

/** Effective switches. Pure. */
export function resolveEffects({ stored, guess, osReduceMotion }: ResolveInput): ResolvedEffects {
  let base: "full" | "reduced";
  if (stored.level === "full" || stored.level === "reduced") {
    base = stored.level;
  } else if (stored.autoReducedForChoppiness) {
    base = "reduced";
  } else {
    base = guess?.level ?? stored.lastGuess ?? "full";
  }
  const switches: EffectSwitches = { ...(base === "full" ? FULL_EFFECTS : REDUCED_EFFECTS) };
  // Auto respects the OS reduce-motion setting: no movement, no moving backdrops.
  if (stored.level === "auto" && osReduceMotion) {
    switches.animations = false;
    switches.backdrops = false;
  }
  for (const name of EFFECT_SWITCH_NAMES) {
    const value = stored.overrides[name];
    if (typeof value === "boolean") switches[name] = value;
  }
  return { switches, base };
}

/**
 * Whether the in-use choppiness monitor may run: only for Auto, only while
 * nothing has already reduced it, and never once the user has made a choice.
 */
export function shouldMonitorChoppiness(stored: StoredEffects, resolved: ResolvedEffects): boolean {
  return (
    stored.level === "auto" &&
    !stored.userChose &&
    !stored.autoReducedForChoppiness &&
    resolved.base === "full"
  );
}

/** Apply the choppiness verdict. A no-op once the user has chosen. */
export function applyChoppinessVerdict(stored: StoredEffects): StoredEffects {
  if (stored.userChose || stored.level !== "auto" || stored.autoReducedForChoppiness) return stored;
  return { ...stored, autoReducedForChoppiness: true };
}

/** A manual level choice. Clears per-switch overrides (the level is the whole choice). */
export function chooseLevel(stored: StoredEffects, level: EffectsLevel): StoredEffects {
  return { ...stored, level, overrides: {}, userChose: true };
}

/** A manual per-switch choice. */
export function chooseSwitch(
  stored: StoredEffects,
  name: EffectSwitchName,
  on: boolean,
): StoredEffects {
  return { ...stored, overrides: { ...stored.overrides, [name]: on }, userChose: true };
}

// ── Persistence (device-local) ──────────────────────────────────────────────

export const EFFECTS_STORAGE_KEY = "prexu.visualEffects.v1";

const storedSchema = z.object({
  level: z.enum(["auto", "full", "reduced"]).catch("auto"),
  overrides: z
    .object({
      animations: z.boolean().optional(),
      blur: z.boolean().optional(),
      backdrops: z.boolean().optional(),
    })
    .catch({}),
  autoReducedForChoppiness: z.boolean().catch(false),
  userChose: z.boolean().catch(false),
  noticeShown: z.boolean().catch(false),
  lastGuess: z.enum(["full", "reduced"]).nullable().catch(null),
});

export function loadStoredEffects(storage: Pick<Storage, "getItem"> | null = safeLocalStorage()): StoredEffects {
  if (!storage) return { ...DEFAULT_STORED_EFFECTS };
  try {
    const raw = storage.getItem(EFFECTS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STORED_EFFECTS };
    const parsed = storedSchema.safeParse({ ...DEFAULT_STORED_EFFECTS, ...JSON.parse(raw) });
    return parsed.success ? parsed.data : { ...DEFAULT_STORED_EFFECTS };
  } catch {
    return { ...DEFAULT_STORED_EFFECTS };
  }
}

export function saveStoredEffects(
  stored: StoredEffects,
  storage: Pick<Storage, "setItem"> | null = safeLocalStorage(),
): void {
  try {
    storage?.setItem(EFFECTS_STORAGE_KEY, JSON.stringify(stored));
  } catch {
    // Storage full or unavailable: the choice holds for this session only.
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== "undefined" ? localStorage : null;
  } catch {
    return null;
  }
}

// ── Document root ───────────────────────────────────────────────────────────

/**
 * `data-fx-<switch>="off"` on <html> for each switch that is off. styles.css
 * keys every reduced rule off these attributes, so every screen follows.
 */
export function applyEffectsToDocument(switches: EffectSwitches, root: HTMLElement | null = docRoot()): void {
  if (!root) return;
  for (const name of EFFECT_SWITCH_NAMES) {
    if (switches[name]) root.removeAttribute(`data-fx-${name}`);
    else root.setAttribute(`data-fx-${name}`, "off");
  }
}

function docRoot(): HTMLElement | null {
  return typeof document !== "undefined" ? document.documentElement : null;
}

export const OS_REDUCE_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

export function osPrefersReducedMotion(): boolean {
  try {
    return typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(OS_REDUCE_MOTION_QUERY).matches
      : false;
  } catch {
    return false;
  }
}
