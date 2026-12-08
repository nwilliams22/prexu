import { useState } from "react";

// Keep page content clear of the fixed bar, including its inset and a 14px gap.
const BAR_WIDTH = 52;
// Vertical room kept free above and below the centred bar: the floating
// controls (pending-invites pill, 16px inset + 44px tall) sit at the top.
const BAR_CLEARANCE = 72;
const BAR_RIGHT = 10;
const ALPHA_JUMP_GUTTER = BAR_WIDTH + BAR_RIGHT + 14;

const LETTERS = "#ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");

interface AlphaJumpBarProps {
  /** Called when a letter is clicked; receives the letter (or "#" for non-alpha) */
  onJump: (letter: string) => void;
  /** Optional set of available first letters to highlight active vs inactive */
  availableLetters?: Set<string>;
}

/**
 * Vertical alphabetical jump bar displayed on the right side of a library view.
 * Clicking a letter scrolls/jumps to items starting with that letter.
 * "#" represents items starting with numbers or special characters.
 */
function AlphaJumpBar({ onJump, availableLetters }: AlphaJumpBarProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);

  return (
    <nav style={styles.container} aria-label="Jump to letter">
      {LETTERS.map((letter, i) => {
        const hasItems = !availableLetters || availableLetters.has(letter);
        const isHovered = hasItems && hoveredIdx === i;
        const isActive = hasItems && activeIdx === i;
        return (
          <button
            key={letter}
            onClick={() => onJump(letter)}
            onMouseEnter={() => setHoveredIdx(i)}
            onMouseLeave={() => {
              setHoveredIdx((prev) => (prev === i ? null : prev));
              setActiveIdx((prev) => (prev === i ? null : prev));
            }}
            onMouseDown={() => setActiveIdx(i)}
            onMouseUp={() => setActiveIdx(null)}
            style={{
              ...styles.letter,
              color: isActive
                ? "var(--on-accent)"
                : hasItems
                  ? "var(--text-primary)"
                  : "var(--text-secondary)",
              opacity: hasItems ? 1 : 0.3,
              background: isActive
                ? "var(--accent)"
                : isHovered
                  ? "var(--bg-3)"
                  : "transparent",
            }}
            aria-label={`Jump to ${letter === "#" ? "numbers" : letter}`}
            disabled={!hasItems}
          >
            {letter}
          </button>
        );
      })}
    </nav>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    position: "fixed",
    right: BAR_RIGHT,
    width: BAR_WIDTH,
    boxSizing: "border-box",
    // The letters shrink to fit instead of scrolling, so all 27 stay
    // reachable at 800x600 (BAD-700). overflowY stays as a last resort.
    maxHeight: `calc(100vh - ${BAR_CLEARANCE * 2}px)`,
    overflowY: "auto",
    scrollbarWidth: "none",
    top: "50%",
    transform: "translateY(-50%)",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    zIndex: 50,
    padding: "8px 4px",
    borderRadius: "12px",
    // Solid, no blur: the bar sits over the scrolling grid, and blurring
    // what scrolls under it re-composites every frame (BAD-639).
    background: "var(--bg-1)",
    border: "1px solid var(--border)",
  },
  letter: {
    width: "44px",
    height: "32px",
    minHeight: 0,
    flexShrink: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    fontSize: "min(0.9rem, 2.3vh)",
    fontWeight: 600,
    background: "transparent",
    color: "var(--text-primary)",
    border: "none",
    cursor: "pointer",
    padding: 0,
    borderRadius: "6px",
    transition: "background 0.1s, color 0.1s",
  },
};

export { LETTERS, ALPHA_JUMP_GUTTER };
export default AlphaJumpBar;
