import { useEffect, useState } from "react";
import { useAuth } from "../hooks/useAuth";
import { getImageUrl, getItemMetadata } from "../services/plex-library";
import type { PlexMediaItem } from "../types/library";

/** Item context stays independent of the mounted, paused player. */
export default function WatchTogetherMediaDetails({ ratingKey }: { ratingKey: string }) {
  const { server } = useAuth();
  const [item, setItem] = useState<PlexMediaItem | null>(null);
  const uri = server?.uri;
  const token = server?.accessToken;
  useEffect(() => {
    let cancelled = false;
    setItem(null);
    if (uri && token && ratingKey) {
      void getItemMetadata<PlexMediaItem>(uri, token, ratingKey).then((detail) => {
        if (!cancelled) setItem(detail);
      }).catch(() => { /* The player surfaces media-load errors; details are optional. */ });
    }
    return () => { cancelled = true; };
  }, [uri, token, ratingKey]);
  if (!item || !uri || !token) return null;
  const context = [
    item.type === "episode" ? `${item.grandparentTitle ?? ""} · S${item.parentIndex ?? "?"} E${item.index ?? "?"}` : item.year,
    item.contentRating,
    item.duration ? `${Math.round(item.duration / 60000)} min` : null,
  ].filter(Boolean).join(" · ");
  // Episodes use the show's art behind the lobby, like the details page.
  const art = item.art || item.grandparentArt;
  const poster = item.type === "episode" ? (item.grandparentThumb || item.thumb) : item.thumb;
  return (
    <>
      {art && (
        // Positioned against .watch-lobby: full-bleed art that scrolls with
        // the page (no blur on scrolling content).
        <div className="watch-lobby-backdrop" aria-hidden="true">
          <img src={getImageUrl(uri, token, art, 1920, 1080)} alt="" />
        </div>
      )}
      <div className="watch-lobby-details">
        {poster && <img src={getImageUrl(uri, token, poster, 360, 540)} alt="" />}
        <div>
          {context && <p className="watch-lobby-context">{context}</p>}
          {item.summary && <p className="watch-lobby-summary">{item.summary}</p>}
        </div>
      </div>
    </>
  );
}
