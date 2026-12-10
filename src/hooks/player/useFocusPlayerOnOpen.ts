import { useEffect, type RefObject } from "react";
import { logger } from "../../services/logger";

/**
 * Moves keyboard focus into the full player when it opens (BAD-782).
 *
 * Playback usually starts from a button on the page underneath, and that
 * page becomes inert as the player covers it (usePageBehindPlayer). Without
 * this, focus is left on an element the user can no longer see or reach,
 * so the first Tab press starts from the top of the document. Focusing the
 * player root (tabIndex -1) makes the next Tab land on the first player
 * control instead.
 *
 * Runs whenever `active` becomes true: on mount and on return from browser
 * PiP. It never steals focus from something already inside the player.
 */
export function useFocusPlayerOnOpen(
  containerRef: RefObject<HTMLElement | null>,
  active: boolean,
): void {
  useEffect(() => {
    if (!active) return;
    const container = containerRef.current;
    if (!container) return;
    if (container.contains(document.activeElement)) return;
    container.focus({ preventScroll: true });
    logger.debug("player:focus", "focus moved into player");
  }, [active, containerRef]);
}
