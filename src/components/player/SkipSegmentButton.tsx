import { useEffect, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { ActiveSegment } from "../../hooks/player/useSkipSegments";
import { BOTTOM_CHROME_SELECTOR } from "../../hooks/player/useSubtitleChromeMargin";
import { resolveSkipPillDecision } from "./skipSegmentDecision";

/** Resting distance (CSS px) from the player bottom while the chrome is hidden. */
export const SKIP_STACK_BOTTOM_DEFAULT = 100;
/** Gap (CSS px) between the stack and the top of the seek-bar time labels. */
export const SKIP_STACK_CHROME_GAP = 16;

/**
 * Bottom offset for the skip stack (BAD-838). While the chrome is shown the
 * stack sits fully above the seek block (time labels included) so it never
 * covers "Ends …", the remaining time or the bar; when it hides, the stack
 * drops back to its resting position.
 */
export function skipStackBottom(chromeVisible: boolean, chromeHeightPx: number): number {
  if (!chromeVisible || !(chromeHeightPx > 0)) return SKIP_STACK_BOTTOM_DEFAULT;
  return Math.max(SKIP_STACK_BOTTOM_DEFAULT, Math.round(chromeHeightPx + SKIP_STACK_CHROME_GAP));
}

/**
 * Distance from the bottom of `container` (the stack's positioning parent)
 * to the top of the seek block — the bottom chrome's first child, which holds
 * the time labels above the bar. 0 when the chrome is absent.
 */
export function measureSeekBlockHeight(container: HTMLElement | null): number {
  const area = document.querySelector<HTMLElement>(BOTTOM_CHROME_SELECTOR);
  if (!area) return 0;
  const seekBlock = (area.firstElementChild as HTMLElement | null) ?? area;
  const top = seekBlock.getBoundingClientRect().top;
  const bottom = container ? container.getBoundingClientRect().bottom : window.innerHeight;
  return Math.max(0, bottom - top);
}

interface SkipSegmentButtonProps {
  segment: ActiveSegment;
  onSkip: () => void;
  onDismiss: () => void;
  hasNextEpisode?: boolean;
  onNextEpisode?: () => void;
  /** True while the player controls (seek bar + buttons) are shown. */
  chromeVisible?: boolean;
}

/**
 * Skip-segment overlay shown during intro/credits markers.
 *
 * Layout:
 *   - Intro: single "Skip Intro" button.
 *   - Credits without next episode: single "Skip Credits" button.
 *   - Credits with next episode: TWO stacked buttons — "Skip Credits"
 *     (primary, top) and "Next Episode" (secondary, below). Splitting them
 *     lets the user skip past credits to watch post-credits scenes (Marvel
 *     stingers, anime omake, etc.) instead of being forced into the next
 *     episode. The 'S' keyboard shortcut always triggers the primary skip;
 *     Shift+N already advances to the next episode globally
 *     (usePlayerKeyboardShortcuts), so no new key is added here.
 */
export default function SkipSegmentButton({
  segment,
  onSkip,
  onDismiss,
  hasNextEpisode,
  onNextEpisode,
  chromeVisible = false,
}: SkipSegmentButtonProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [chromeHeight, setChromeHeight] = useState(0);

  // Track the seek block's height above the player bottom while the chrome is
  // shown. A ResizeObserver on the bottom chrome catches control compaction,
  // a long "Ends at" label wrapping, and window/fullscreen resizes.
  useLayoutEffect(() => {
    if (!chromeVisible) return;
    const parent = containerRef.current?.offsetParent as HTMLElement | null;
    const update = () => setChromeHeight(measureSeekBlockHeight(parent ?? null));
    update();
    window.addEventListener("resize", update);
    const area = document.querySelector<HTMLElement>(BOTTOM_CHROME_SELECTOR);
    const observer =
      area && typeof ResizeObserver !== "undefined" ? new ResizeObserver(update) : null;
    if (observer && area) {
      observer.observe(area);
      if (area.firstElementChild) observer.observe(area.firstElementChild);
    }
    return () => {
      window.removeEventListener("resize", update);
      observer?.disconnect();
    };
  }, [chromeVisible]);

  const bottom = skipStackBottom(chromeVisible, chromeHeight);

  const { primaryLabel, showNextEpisode } = resolveSkipPillDecision(
    segment.type,
    Boolean(hasNextEpisode),
    Boolean(onNextEpisode),
  );

  // Keyboard: S always triggers the primary skip (intro or credits).
  // Guard: do not intercept while the user is typing in an input-like element.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        target instanceof HTMLSelectElement ||
        // isContentEditable reflects the computed state; the contentEditable
        // attribute check covers environments (e.g. jsdom) that don't implement
        // the computed property.
        target?.isContentEditable ||
        target?.contentEditable === "true"
      ) {
        return;
      }
      if (e.key === "s" || e.key === "S") {
        if (e.shiftKey) return; // Shift+S reserved for future bindings
        e.preventDefault();
        onSkip();
      }
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [onSkip]);

  const handleNextEpisodeClick = useCallback(() => {
    if (onNextEpisode) onNextEpisode();
  }, [onNextEpisode]);

  return (
    <div
      ref={containerRef}
      data-testid="skip-segment-stack"
      style={{ ...styles.container, bottom: `${bottom}px` }}
    >
      <div style={styles.buttonStack}>
        <button
          onClick={onSkip}
          style={styles.button}
          aria-label={primaryLabel}
        >
          {primaryLabel}
          <ChevronIcon />
        </button>
        {showNextEpisode && (
          <button
            onClick={handleNextEpisodeClick}
            style={styles.secondaryButton}
            aria-label="Next Episode"
          >
            Next Episode
            <ChevronIcon />
          </button>
        )}
      </div>
      <button
        onClick={onDismiss}
        style={styles.dismissButton}
        aria-label="Dismiss"
      >
        <svg width={14} height={14} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5}>
          <line x1={18} y1={6} x2={6} y2={18} />
          <line x1={6} y1={6} x2={18} y2={18} />
        </svg>
      </button>
    </div>
  );
}

function ChevronIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <polyline points="5 4 15 12 5 20" />
      <line x1={19} y1={5} x2={19} y2={19} />
    </svg>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    position: "absolute",
    bottom: `${SKIP_STACK_BOTTOM_DEFAULT}px`,
    right: "2rem",
    // Same 0.3 s ease as the controls' opacity fade, so the stack rides up
    // and down with the chrome.
    transition: "bottom 0.3s ease",
    display: "flex",
    alignItems: "flex-end",
    gap: "0.5rem",
    zIndex: 20,
    animation: "skipSlideIn 0.3s ease-out",
  },
  buttonStack: {
    display: "flex",
    flexDirection: "column",
    gap: "0.5rem",
    alignItems: "stretch",
  },
  button: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.5rem",
    background: "rgba(255, 255, 255, 0.95)",
    color: "#000",
    fontSize: "0.95rem",
    fontWeight: 600,
    padding: "0.6rem 1.25rem",
    borderRadius: "6px",
    border: "none",
    cursor: "pointer",
    boxShadow: "0 4px 20px rgba(0, 0, 0, 0.4)",
    transition: "background 0.15s ease, transform 0.15s ease",
  },
  secondaryButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "0.5rem",
    background: "rgba(0, 0, 0, 0.7)",
    color: "#fff",
    fontSize: "0.9rem",
    fontWeight: 500,
    padding: "0.55rem 1.15rem",
    borderRadius: "6px",
    border: "1px solid rgba(255,255,255,0.2)",
    cursor: "pointer",
    backdropFilter: "blur(4px)",
  },
  dismissButton: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: "32px",
    height: "32px",
    borderRadius: "50%",
    background: "rgba(0, 0, 0, 0.6)",
    color: "rgba(255, 255, 255, 0.8)",
    border: "none",
    cursor: "pointer",
    backdropFilter: "blur(4px)",
    padding: 0,
  },
};
