/**
 * Keyboard shortcut handling for the video player.
 */

import { useEffect, useRef } from "react";
import type { NormalizationPreset } from "../../types/preferences";
import { logger } from "../../services/logger";
import {
  PLAYER_GAIN_MAX,
  PLAYER_GAIN_MIN,
  PLAYER_GAIN_STEP,
  PLAYER_VOLUME_KEY_STEP,
  PLAYER_VOLUME_MAX,
  PLAYER_VOLUME_MIN,
} from "../../constants/playerLimits";

/** Round away float drift from repeated 0.1 / 0.25 steps. */
const round2 = (v: number) => Math.round(v * 100) / 100;

export interface KeyboardShortcutDeps {
  /** Release main-window keys while browser PiP exposes the library. */
  enabled?: boolean;
  /** Toggle play/pause (sync-aware) */
  togglePlay: () => void;
  /** Seek to time (sync-aware) */
  seek: (time: number) => void;
  /** Current playback time in seconds */
  currentTime: number;
  /** Total duration in seconds */
  duration: number;
  /** Current volume 0-1 */
  volume: number;
  /** Set volume */
  setVolume: (v: number) => void;
  /** Toggle fullscreen */
  toggleFullscreen: () => void;
  /** Toggle mute */
  toggleMute: () => void;
  /** Whether currently fullscreen */
  isFullscreen: boolean;
  /**
   * A player panel or popup (subtitles, audio, enhancements, speed, queue) is
   * open. Those close themselves on Escape, so Escape must not also leave the
   * player.
   */
  panelOpen?: boolean;
  /** The keyboard shortcuts overlay is open; Escape closes it. */
  shortcutsOpen?: boolean;
  /** Navigate back */
  onBack: () => void;
  /** Reset controls hide timer */
  resetHideTimer: () => void;
  /** Chapter markers */
  chapters: Array<{ startTimeOffset: number }>;
  /** Audio enhancement values */
  volumeBoost: number;
  normalizationPreset: NormalizationPreset;
  /** Audio enhancement change handler */
  onAudioEnhancementChange: (changes: {
    volumeBoost?: number;
    normalizationPreset?: NormalizationPreset;
  }) => void;
  /** Episode navigation */
  onNextEpisode?: () => void;
  onPrevEpisode?: () => void;
  /** Picture-in-Picture toggle */
  togglePiP?: () => void;
  /** Toggle keyboard shortcuts overlay */
  onToggleShortcuts?: () => void;
}

export function usePlayerKeyboardShortcuts(deps: KeyboardShortcutDeps): void {
  // The handler reads everything through this ref so the global keydown
  // listener is registered exactly once per mount. Several deps change at
  // the 4 Hz time-pos rate (currentTime) or per user gesture (volume,
  // chapters), and listing them as effect deps removed/re-added the
  // window listener several times per second for the whole session.
  const depsRef = useRef(deps);
  depsRef.current = deps;

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // A focused <select> (the speed menu) owns Space/arrows/Enter: taking
      // them here toggled playback and preventDefault() stopped the native
      // select from opening or changing, so it was unusable by keyboard.
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement ||
        e.target instanceof HTMLSelectElement
      )
        return;

      const deps = depsRef.current;
      if (deps.enabled === false) return;

      deps.resetHideTimer();
      logger.debug("player:keys", e.key);

      switch (e.key) {
        case " ":
        case "k":
          e.preventDefault();
          deps.togglePlay();
          break;
        case "ArrowLeft":
          e.preventDefault();
          if (e.shiftKey) {
            // Chapter skip backward (or 30s fallback)
            if (deps.chapters.length > 0) {
              const currentMs = deps.currentTime * 1000;
              const sorted = [...deps.chapters].sort((a, b) => b.startTimeOffset - a.startTimeOffset);
              const prev = sorted.find((c) => c.startTimeOffset < currentMs - 2000);
              if (prev) { deps.seek(prev.startTimeOffset / 1000); break; }
            }
            deps.seek(Math.max(0, deps.currentTime - 30));
          } else {
            deps.seek(Math.max(0, deps.currentTime - 10));
          }
          break;
        case "ArrowRight":
          e.preventDefault();
          if (e.shiftKey) {
            // Chapter skip forward (or 30s fallback)
            if (deps.chapters.length > 0) {
              const currentMs = deps.currentTime * 1000;
              const next = deps.chapters.find((c) => c.startTimeOffset > currentMs + 1000);
              if (next) { deps.seek(next.startTimeOffset / 1000); break; }
            }
            deps.seek(Math.min(deps.duration, deps.currentTime + 30));
          } else {
            deps.seek(Math.min(deps.duration, deps.currentTime + 10));
          }
          break;
        case "ArrowUp":
          e.preventDefault();
          deps.setVolume(
            round2(Math.min(PLAYER_VOLUME_MAX, deps.volume + PLAYER_VOLUME_KEY_STEP)),
          );
          break;
        case "ArrowDown":
          e.preventDefault();
          deps.setVolume(
            round2(Math.max(PLAYER_VOLUME_MIN, deps.volume - PLAYER_VOLUME_KEY_STEP)),
          );
          break;
        case "f":
          deps.toggleFullscreen();
          break;
        case "m":
          deps.toggleMute();
          break;
        case "Escape":
          // Innermost first: a panel (closes itself), the shortcuts
          // overlay, fullscreen, and only then the player.
          if (deps.panelOpen) {
            break;
          } else if (deps.shortcutsOpen) {
            deps.onToggleShortcuts?.();
          } else if (deps.isFullscreen) {
            deps.toggleFullscreen();
          } else {
            deps.onBack();
          }
          break;
        // Audio enhancement shortcuts
        case "[":
          if (deps.volumeBoost <= PLAYER_GAIN_MIN) break;
          deps.onAudioEnhancementChange({
            volumeBoost: round2(
              Math.max(PLAYER_GAIN_MIN, Math.min(PLAYER_GAIN_MAX, deps.volumeBoost - PLAYER_GAIN_STEP)),
            ),
          });
          break;
        case "]":
          // A default above the panel maximum (Settings allows 5x) is left
          // alone rather than pulled down by an "increase" key.
          if (deps.volumeBoost >= PLAYER_GAIN_MAX) break;
          deps.onAudioEnhancementChange({
            volumeBoost: round2(Math.min(PLAYER_GAIN_MAX, deps.volumeBoost + PLAYER_GAIN_STEP)),
          });
          break;
        case "n":
        case "N":
          if (e.shiftKey) {
            if (deps.onNextEpisode) deps.onNextEpisode();
          } else {
            const cycle: NormalizationPreset[] = ["off", "light", "night"];
            const idx = cycle.indexOf(deps.normalizationPreset);
            const nextPreset = cycle[(idx + 1) % cycle.length];
            deps.onAudioEnhancementChange({ normalizationPreset: nextPreset });
          }
          break;
        case "p":
        case "P":
          if (e.shiftKey) {
            if (deps.onPrevEpisode) deps.onPrevEpisode();
          } else {
            if (deps.togglePiP) deps.togglePiP();
          }
          break;
        case "?":
          if (deps.onToggleShortcuts) deps.onToggleShortcuts();
          break;
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);
}
