import { useState } from "react";

interface HeroPosterProps {
  /** Resolved image URL; empty when the item has no thumb. */
  src: string;
  /** Title shown on the stand-in tile, and the image's alt text. */
  title: string;
  style: React.CSSProperties;
}

/**
 * Poster in the details hero. When Plex has no thumb (or the image fails),
 * shows a tinted tile with the title instead of a broken image with its alt
 * text in a white box (BAD-716 note 2).
 */
export default function HeroPoster({ src, title, style }: HeroPosterProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  if (!src || failedSrc === src) {
    return (
      <div
        role="img"
        aria-label={title}
        data-testid="hero-poster-fallback"
        style={{ ...style, ...fallbackStyle }}
      >
        <span style={fallbackTitle}>{title}</span>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={title}
      loading="eager"
      decoding="async"
      onError={() => setFailedSrc(src)}
      style={style}
    />
  );
}

const fallbackStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "var(--space-4)",
  boxSizing: "border-box",
  background: "linear-gradient(160deg, var(--bg-3), var(--bg-1))",
  border: "1px solid var(--border)",
  overflow: "hidden",
};

const fallbackTitle: React.CSSProperties = {
  fontFamily: "var(--font-display)",
  fontSize: "var(--fs-subsection)",
  fontWeight: 700,
  lineHeight: 1.2,
  color: "var(--text-2)",
  textAlign: "center",
  overflowWrap: "anywhere",
};
