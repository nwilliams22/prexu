import { useEffect, useState } from "react";

interface ScrubPreviewImageProps {
  /** Complete URL for the hovered timestamp, or null outside the seek bar. */
  url: string | null;
}

/**
 * Request only after the pointer settles. Image decoding is asynchronous and
 * delegated to the browser; no BIF archive, canvas or video decoder is retained.
 * The parent keys this component by media/server so failures and loaded images
 * cannot leak into the next playback session.
 */
export default function ScrubPreviewImage({ url }: ScrubPreviewImageProps) {
  const [requested, setRequested] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!url || failed) return;
    const timer = window.setTimeout(() => setRequested(url), 120);
    return () => window.clearTimeout(timer);
  }, [url, failed]);

  if (!url || !requested || failed) return null;
  return (
    <img
      key={requested}
      className="pc-seek-preview-still"
      src={requested}
      alt=""
      decoding="async"
      style={{ display: loaded === url && requested === url ? undefined : "none" }}
      onLoad={() => setLoaded(requested)}
      onError={() => setFailed(true)}
    />
  );
}
