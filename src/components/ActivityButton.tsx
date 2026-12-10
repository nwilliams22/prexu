/**
 * Server activity entry at the foot of the navigation rail (SH-14/15).
 *
 * - Idle: activity icon
 * - Active: spinning ring around the icon
 * - Badge: number of active streams
 * - Click: toggles the ActivityPanel popover, opening to the rail's right
 */

import { useRef, useState } from "react";
import { Activity } from "lucide-react";
import { useServerActivity } from "../hooks/useServerActivity";
import ActivityPanel from "./ActivityPanel";

interface ActivityButtonProps {
  /** The rail is expanded: show the "Activity" label. */
  expanded?: boolean;
}

function ActivityButton({ expanded = false }: ActivityButtonProps) {
  const { isActive, sessions } = useServerActivity();
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; bottom: number } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  const sessionCount = sessions.length;
  const label = isActive
    ? "Server activity in progress"
    : sessionCount > 0
      ? `${sessionCount} active stream${sessionCount !== 1 ? "s" : ""}`
      : "Server activity";

  const toggle = () => {
    if (!open && buttonRef.current) {
      const r = buttonRef.current.getBoundingClientRect();
      // Beside the rail's own edge, not the button's, so it never overlaps.
      const railRight = buttonRef.current.closest("nav")?.getBoundingClientRect().right ?? r.right;
      setPos({ left: Math.round(railRight + 8), bottom: Math.max(8, window.innerHeight - r.bottom) });
    }
    setOpen((o) => !o);
  };

  return (
    <div style={styles.wrapper}>
      <button
        ref={buttonRef}
        type="button"
        className="rail-item"
        onClick={toggle}
        aria-label={label}
        aria-expanded={open}
        data-tip={expanded ? undefined : label}
      >
        <span className="rail-icon">
          {/* Spinning ring (visible only when activities are running). The
              rotation runs on this HTML element on its own compositing
              layer, not on the <svg>: under WebKitGTK GPU compositing an SVG
              transform animation stopped whenever the rail item repainted
              (hover, the open panel's progress updates) (BAD-727). */}
          {isActive && (
            <span
              className="activity-ring spin-forever"
              aria-hidden="true"
              data-testid="activity-spinner"
            >
              <svg width={32} height={32} viewBox="0 0 32 32">
                <circle
                  cx={16}
                  cy={16}
                  r={14}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth={2}
                  strokeDasharray="22 66"
                  strokeLinecap="round"
                />
              </svg>
            </span>
          )}
          <Activity size={22} strokeWidth={2} aria-hidden="true" />
          {sessionCount > 0 && (
            <span className="rail-badge" aria-hidden="true">
              {sessionCount > 9 ? "9+" : sessionCount}
            </span>
          )}
        </span>
        <span className="rail-label" aria-hidden="true">Activity</span>
      </button>

      {open && (
        <ActivityPanel
          onClose={() => setOpen(false)}
          anchorRef={buttonRef}
          style={{ position: "fixed", top: "auto", right: "auto", marginTop: 0, zIndex: 1200, ...pos }}
        />
      )}
    </div>
  );
}

const styles: Record<string, React.CSSProperties> = {
  wrapper: {
    position: "relative",
  },
};

export default ActivityButton;
