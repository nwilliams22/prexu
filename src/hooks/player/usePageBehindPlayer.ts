import { useEffect, useRef, type RefObject } from "react";
import {
  usePlayerSession,
  usePlayerBrowserPiP,
  usePlayerMinimize,
} from "../../contexts/PlayerContext";
import { logger } from "../../services/logger";

/**
 * Keyboard side of the full-player overlay for the page layer underneath it
 * (BAD-782). usePlayerLayerStyle already fades that layer to opacity 0 and
 * turns off pointer events while the full player is up, but neither of those
 * removes the page's controls from the Tab order: a keyboard user who started
 * playback from a detail page had to press Tab nine times through invisible
 * page buttons before reaching the player's seek bar.
 *
 * Returns `true` while the full player covers the page. AppLayout applies
 * `inert` + `aria-hidden` from it, which takes every page control out of the
 * Tab order and the accessibility tree (the player itself mounts outside
 * AppLayout, so it is unaffected).
 *
 * It also remembers the last element focused inside the layer. When the full
 * player goes away (exit, Escape, or minimize), focus returns to that element
 * — normally the Play button that opened the player — instead of being left
 * on <body>. It only does so when nothing else has claimed focus meanwhile.
 */
export function usePageBehindPlayer(layerRef: RefObject<HTMLElement | null>): boolean {
  const { session } = usePlayerSession();
  const { isMinimized } = usePlayerMinimize();
  const { isBrowserPiPActive } = usePlayerBrowserPiP();
  const isFullPlayer = session != null && !isMinimized && !isBrowserPiPActive;

  // Last element that held focus inside the page layer. Tracked continuously
  // rather than read when the player opens, because by then the browser may
  // already have blurred it (focus fix-up for a newly inert subtree).
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof HTMLElement) lastFocusedRef.current = e.target;
    };
    layer.addEventListener("focusin", onFocusIn);
    return () => layer.removeEventListener("focusin", onFocusIn);
  }, [layerRef]);

  const wasFullPlayerRef = useRef(isFullPlayer);
  useEffect(() => {
    const wasFullPlayer = wasFullPlayerRef.current;
    wasFullPlayerRef.current = isFullPlayer;
    if (isFullPlayer) {
      logger.debug("player:focus", "page layer inert under full player");
      return;
    }
    if (!wasFullPlayer) return;
    const target = lastFocusedRef.current;
    const layer = layerRef.current;
    const active = document.activeElement;
    const focusIsFree = active == null || active === document.body;
    if (!focusIsFree || !target || !layer || !target.isConnected || !layer.contains(target)) {
      logger.debug("player:focus", "page layer interactive; focus not restored", {
        focusIsFree,
        hasTarget: target != null,
      });
      return;
    }
    target.focus({ preventScroll: true });
    logger.debug("player:focus", "page layer interactive; focus restored to opener");
  }, [isFullPlayer, layerRef]);

  return isFullPlayer;
}
