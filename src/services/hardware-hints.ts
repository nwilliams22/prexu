/**
 * Local hardware hints for the "Auto" visual-effects level (prexu-6blw.1).
 *
 * Wraps the `get_hardware_hints` Tauri command (src-tauri/src/system_hints.rs).
 * Everything is read locally; nothing is sent anywhere. Each field is `null`
 * when the platform could not report it reliably — callers must treat `null`
 * as "unknown", not as `false`/`0`.
 *
 * Call lazily (after first paint), never on the startup path. The first call
 * probes the GPU once per process (~ a GL context on Linux, a Metal device on
 * macOS); the result is memoized here too.
 */

import { z } from "zod";
import { logger } from "./logger";

const hardwareHintsSchema = z.object({
  platform: z.string(),
  /** Total physical memory in MiB. */
  totalMemoryMb: z.number().int().positive().nullable(),
  /** Logical CPU cores available to the app. */
  logicalCores: z.number().int().positive().nullable(),
  /** `false` when rendering is in software (llvmpipe, WARP, no Metal device). */
  gpuAccelerated: z.boolean().nullable(),
  /** Renderer / adapter name the GPU verdict was based on. */
  gpuRenderer: z.string().nullable(),
  /** `true` when the OS asks apps to reduce motion. */
  reduceMotion: z.boolean().nullable(),
  /** Time the native command took. */
  elapsedMs: z.number(),
});

export type HardwareHints = z.infer<typeof hardwareHintsSchema>;

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

let cached: Promise<HardwareHints | null> | null = null;

async function fetchHardwareHints(): Promise<HardwareHints | null> {
  if (!isTauriRuntime()) return null;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    const raw = await invoke<unknown>("get_hardware_hints");
    const parsed = hardwareHintsSchema.safeParse(raw);
    if (!parsed.success) {
      void logger.warn("system:hints", "unexpected get_hardware_hints payload", {
        issues: parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`),
      });
      return null;
    }
    void logger.debug("system:hints", "hardware hints", parsed.data);
    return parsed.data;
  } catch (err) {
    void logger.warn("system:hints", "get_hardware_hints failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/**
 * Hardware hints, or `null` outside the desktop app or when the command fails.
 * Memoized; pass `{ refresh: true }` to re-read (e.g. to pick up a changed
 * OS reduce-motion setting — the GPU probe stays cached natively).
 */
export function getHardwareHints(
  options: { refresh?: boolean } = {},
): Promise<HardwareHints | null> {
  if (!cached || options.refresh) {
    const pending = fetchHardwareHints();
    cached = pending;
    // Do not memoize a failure; the next caller retries.
    void pending.then((result) => {
      if (result === null && cached === pending) cached = null;
    });
  }
  return cached;
}

/** Test-only: forget the memoized result. */
export function resetHardwareHintsCacheForTests(): void {
  cached = null;
}
