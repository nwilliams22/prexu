import { memo } from "react";

interface SkeletonCardProps {
  /** px, or "fill" for the width of the grid cell (keeps `aspectRatio`). */
  width?: number | "fill";
  aspectRatio?: number;
  index?: number;
}

function SkeletonCard({ width = 160, aspectRatio = 1.5, index = 0 }: SkeletonCardProps) {
  const fill = width === "fill";
  const height = fill ? undefined : Math.round(width * aspectRatio);
  const delay = `${index * 0.1}s`;

  return (
    <div style={{ ...styles.card, width: fill ? "100%" : width }}>
      <div
        className="shimmer"
        style={{
          ...styles.image,
          height,
          aspectRatio: fill ? `1 / ${aspectRatio}` : undefined,
          animationDelay: delay,
        }}
      />
      <div style={styles.textArea}>
        <div className="shimmer" style={{ ...styles.titleLine, animationDelay: delay }} />
        <div className="shimmer" style={{ ...styles.subtitleLine, animationDelay: delay }} />
      </div>
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  card: {
    display: "flex",
    flexDirection: "column",
    flexShrink: 0,
  },
  image: {
    width: "100%",
    borderRadius: "var(--r-card)",
  },
  textArea: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    padding: "0.4rem 0.15rem 0",
  },
  titleLine: {
    height: "12px",
    width: "80%",
    borderRadius: "3px",
  },
  subtitleLine: {
    height: "10px",
    width: "50%",
    borderRadius: "3px",
  },
};

export default memo(SkeletonCard);
