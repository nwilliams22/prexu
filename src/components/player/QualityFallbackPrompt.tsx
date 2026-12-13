import type { QualityFallbackOffer } from "../../hooks/player/useStarvationFallback";

interface QualityFallbackPromptProps {
  offer: QualityFallbackOffer;
  onAccept: () => void;
  onDismiss: () => void;
  /**
   * Laid out by a parent column (the Watch Together top-right stack, below
   * the participant avatars) instead of pinned to the top-right corner.
   */
  stacked?: boolean;
}

/**
 * Non-blocking offer shown when playback drops too many frames to keep up
 * (prexu-wl3b.19). Playback keeps running underneath; accepting reloads the
 * item at the current position on a lower-resolution server transcode, and
 * dismissing hides the offer for the rest of the item.
 */
export default function QualityFallbackPrompt({ offer, onAccept, onDismiss, stacked = false }: QualityFallbackPromptProps) {
  return (
    <div style={stacked ? styles.stacked : styles.container} role="status" aria-live="polite" data-testid="quality-fallback-prompt">
      <div style={styles.text}>
        <strong style={styles.title}>Playback is stuttering</strong>
        <span>This computer is dropping frames on this video.</span>
      </div>
      <div style={styles.actions}>
        <button type="button" onClick={onAccept} style={styles.primary}>
          Switch to {offer.preset} (server transcode)
        </button>
        <button type="button" onClick={onDismiss} style={styles.secondary}>
          Keep current quality
        </button>
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  container: {
    position: "absolute",
    top: "5rem",
    right: "2rem",
    maxWidth: "22rem",
    display: "flex",
    flexDirection: "column",
    gap: "0.75rem",
    padding: "0.9rem 1rem",
    borderRadius: "8px",
    background: "rgba(0, 0, 0, 0.8)",
    color: "#fff",
    border: "1px solid rgba(255, 255, 255, 0.2)",
    boxShadow: "0 4px 20px rgba(0, 0, 0, 0.4)",
    backdropFilter: "blur(4px)",
    zIndex: 21,
    fontSize: "0.9rem",
    animation: "skipSlideIn 0.3s ease-out",
  },
  text: { display: "flex", flexDirection: "column", gap: "0.25rem" },
  title: { fontSize: "0.95rem" },
  actions: { display: "flex", flexWrap: "wrap", gap: "0.5rem" },
  primary: {
    background: "rgba(255, 255, 255, 0.95)",
    color: "#000",
    fontWeight: 600,
    padding: "0.5rem 0.9rem",
    borderRadius: "6px",
    border: "none",
    cursor: "pointer",
  },
  secondary: {
    background: "transparent",
    color: "#fff",
    padding: "0.5rem 0.9rem",
    borderRadius: "6px",
    border: "1px solid rgba(255, 255, 255, 0.3)",
    cursor: "pointer",
  },
};

/** Same box, positioned by the parent column instead of the player corner. */
styles.stacked = { ...styles.container, position: "relative", top: undefined, right: undefined };
