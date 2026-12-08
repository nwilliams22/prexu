import type { CSSProperties } from "react";
import markUrl from "../../assets/brand/prexu-logo-mark.svg";

/** Width / height of the master mark's viewBox (744 x 630). */
const MARK_ASPECT = 744 / 630;

interface BrandMarkProps {
  /** Rendered height in CSS pixels; width follows the mark's aspect ratio. */
  height: number;
  /**
   * Accessible name. Omit (or pass "") when visible "Prexu" text sits next
   * to the mark, so screen readers do not announce the name twice.
   */
  label?: string;
  style?: CSSProperties;
}

/** The Prexu logo mark (Watch Together), from assets/brand. */
export default function BrandMark({ height, label = "", style }: BrandMarkProps) {
  return (
    <img
      src={markUrl}
      alt={label}
      aria-hidden={label ? undefined : true}
      width={Math.round(height * MARK_ASPECT)}
      height={height}
      draggable={false}
      data-testid="brand-mark"
      style={{ display: "block", flexShrink: 0, ...style }}
    />
  );
}
