import { Bookmark } from "lucide-react";
import { useWatchlistMembership } from "../hooks/useWatchlist";
import { toggleWatchlist } from "../services/watchlist-store";
import { watchlistTargetFromGuid, type WatchlistEntry } from "../services/plex-watchlist";

interface WatchlistButtonProps {
  target: WatchlistEntry & { viaShow?: boolean };
  style?: React.CSSProperties;
}

/** Details-page button that adds a title to the Plex watchlist or removes it. */
function WatchlistButton({ target, style }: WatchlistButtonProps) {
  const membership = useWatchlistMembership(target.id);
  if (membership === "unknown") return null;
  const on = membership.startsWith("on");
  const pending = membership.endsWith("pending");
  const what = target.viaShow ? "Show " : "";
  return (
    <button
      type="button"
      onClick={() => void toggleWatchlist(target)}
      disabled={pending}
      style={{ ...styles.button, ...style, opacity: pending ? 0.6 : 1 }}
    >
      <Bookmark size={18} fill={on ? "currentColor" : "none"} aria-hidden="true" />
      {on ? `Remove ${what}from Watchlist` : `Add ${what}to Watchlist`}
    </button>
  );
}

interface PosterWatchlistButtonProps {
  guid: string;
  title: string;
  /** The card is hovered. The button also shows itself on keyboard focus. */
  visible: boolean;
}

/** Bookmark in a poster's top-left corner. */
export function PosterWatchlistButton({ guid, title, visible }: PosterWatchlistButtonProps) {
  const target = watchlistTargetFromGuid(guid, title);
  const membership = useWatchlistMembership(target?.id);
  if (!target || membership === "unknown") return null;
  const on = membership.startsWith("on");
  return (
    <button
      type="button"
      className="poster-watchlist"
      data-visible={visible ? "true" : undefined}
      disabled={membership.endsWith("pending")}
      onClick={(e) => {
        e.stopPropagation();
        void toggleWatchlist(target);
      }}
      onKeyDown={(e) => e.stopPropagation()}
      aria-label={on ? `Remove ${title} from Watchlist` : `Add ${title} to Watchlist`}
      title={on ? "Remove from Watchlist" : "Add to Watchlist"}
    >
      <Bookmark size={16} fill={on ? "currentColor" : "none"} aria-hidden="true" />
    </button>
  );
}

const styles: Record<string, React.CSSProperties> = {
  // Matches WatchedToggleButton, which it sits beside.
  button: {
    display: "inline-flex",
    whiteSpace: "nowrap",
    flexShrink: 0,
    alignItems: "center",
    gap: "0.5rem",
    padding: "0.65rem 1.5rem",
    fontSize: "0.95rem",
    fontWeight: 600,
    borderRadius: "8px",
    border: "1px solid rgba(255,255,255,0.15)",
    background: "rgba(255,255,255,0.08)",
    color: "var(--text-primary)",
    cursor: "pointer",
    transition: "opacity 0.15s",
  },
};

export default WatchlistButton;
