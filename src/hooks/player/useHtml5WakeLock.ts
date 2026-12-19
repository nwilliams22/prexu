import { useEffect, type RefObject } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { logger } from "../../services/logger";

// Preserve event order across effect cleanup, rapid pause/resume and remounts.
// No fire-and-forget race where a late acquire outlives the player's teardown.
let pending = Promise.resolve();
function setAwake(active: boolean) {
  pending = pending
    .then(() => invoke<void>("playback_set_awake", { active }))
    .catch(() => logger.debug("player:wake", "Wake request unavailable"));
}

export function useHtml5WakeLock(videoRef: RefObject<HTMLVideoElement | null>, source: string, failed: boolean) {
  useEffect(() => {
    const video = videoRef.current;
    if (!isTauri() || !video) return;
    if (failed) {
      setAwake(false);
      return;
    }
    let active = false;
    const update = (value: boolean) => {
      if (active === value) return;
      active = value;
      setAwake(value);
    };
    // `play` expresses intent; `playing` confirms media is actually advancing.
    // Keep the request through short seeks/buffering until pause or teardown.
    const playing = () => update(true);
    const stopped = () => update(false);
    video.addEventListener("playing", playing);
    for (const event of ["pause", "ended", "emptied", "error"]) video.addEventListener(event, stopped);
    return () => {
      video.removeEventListener("playing", playing);
      for (const event of ["pause", "ended", "emptied", "error"]) video.removeEventListener(event, stopped);
      stopped();
    };
  }, [videoRef, source, failed]);
}
