import { memo } from "react";
import { detailStyles } from "../../utils/detail-styles";

/**
 * Detail-shaped loading placeholder for ItemDetail's true cold-load state
 * (no cached data yet). It has the A · Cinema shape of the page it stands
 * in for: a full-width hero (72 % of the window) with the title block at
 * its lower left, then a couple of shelves. The hero's top padding is the
 * same `--shell-float-clear` the real hero uses, so nothing sits under the
 * floating back/forward pill (BAD-664). The shimmer stops under reduced
 * motion via the global `.shimmer` rule.
 */
function DetailSkeleton() {
  return (
    <div aria-busy="true" aria-label="Loading item details">
      <div style={styles.hero} data-testid="detail-skeleton-hero">
        <div style={styles.info}>
          <div className="shimmer" style={styles.title} />
          <div className="shimmer" style={styles.metaRow} />
          <div style={styles.buttonRow}>
            {[132, 168, 150, 120].map((w, i) => (
              <div key={i} className="shimmer" style={{ ...styles.button, width: `${w}px` }} />
            ))}
          </div>
          <div className="shimmer" style={styles.summaryLine} />
          <div className="shimmer" style={{ ...styles.summaryLine, width: "70%" }} />
        </div>
      </div>

      {[0, 1].map((rowIndex) => (
        <div key={rowIndex} style={styles.row}>
          <div className="shimmer" style={styles.rowTitle} />
          <div style={styles.rowCards}>
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="shimmer"
                style={{ ...styles.card, animationDelay: `${i * 0.08}s` }}
              />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  hero: {
    ...detailStyles.cinemaHero,
    marginBottom: "var(--space-6)",
  },
  info: {
    ...detailStyles.cinemaInfo,
    width: "100%",
  },
  title: {
    height: "3rem",
    width: "min(560px, 70%)",
    borderRadius: "var(--r-sm)",
  },
  metaRow: {
    height: "1.1rem",
    width: "min(360px, 50%)",
    borderRadius: "var(--r-sm)",
  },
  buttonRow: {
    display: "flex",
    flexWrap: "wrap",
    gap: "var(--space-3)",
    margin: "var(--space-2) 0",
  },
  button: {
    height: "2.6rem",
    borderRadius: "var(--r-btn)",
  },
  summaryLine: {
    height: "0.95rem",
    width: "min(900px, 100%)",
    borderRadius: "var(--r-sm)",
  },
  row: {
    padding: "0 var(--space-7)",
    marginBottom: "var(--space-6)",
  },
  rowTitle: {
    height: "1.15rem",
    width: "160px",
    borderRadius: "var(--r-sm)",
    marginBottom: "var(--space-3)",
  },
  rowCards: {
    display: "flex",
    gap: "var(--space-5)",
    overflow: "hidden",
  },
  card: {
    width: "170px",
    height: "255px",
    borderRadius: "var(--r-card)",
    flexShrink: 0,
  },
};

export default memo(DetailSkeleton);
