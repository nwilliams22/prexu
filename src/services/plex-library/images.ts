/**
 * Image URL construction for Plex transcoded images.
 */

export function getImageUrl(
  serverUri: string,
  serverToken: string,
  imagePath: string,
  width: number,
  height: number
): string {
  if (!imagePath) return "";
  const params = new URLSearchParams({
    url: imagePath,
    width: String(width),
    height: String(height),
    minSize: "1",
    upscale: "1",
    "X-Plex-Token": serverToken,
  });
  return `${serverUri}/photo/:/transcode?${params.toString()}`;
}

/**
 * Generate a tiny placeholder URL for blur-up progressive loading.
 * Returns a 20px-wide version of the image that loads almost instantly.
 */
export function getPlaceholderUrl(
  serverUri: string,
  serverToken: string,
  imagePath: string,
  aspectRatio = 1.5,
): string {
  if (!imagePath) return "";
  const width = 20;
  const height = Math.round(width * aspectRatio);
  return getImageUrl(serverUri, serverToken, imagePath, width, height);
}

/**
 * Generate a srcSet string for responsive poster images.
 * Provides 1x, 1.5x, and 2x resolution variants.
 */
export function getImageSrcSet(
  serverUri: string,
  serverToken: string,
  imagePath: string,
  baseWidth: number,
  aspectRatio = 1.5,
): string {
  if (!imagePath) return "";
  const sizes = [1, 1.5, 2];
  return sizes
    .map((scale) => {
      const w = Math.round(baseWidth * scale);
      const h = Math.round(w * aspectRatio);
      const url = getImageUrl(serverUri, serverToken, imagePath, w, h);
      return `${url} ${w}w`;
    })
    .join(", ");
}

/** Largest backdrop the app requests: the old fixed size, and a 1080p screen. */
export const BACKDROP_MAX_WIDTH = 1920;
const BACKDROP_MIN_WIDTH = 640;
const BACKDROP_STEP = 320;
/** Tallest backdrop band (details hero, 72vh) as a fraction of the window. */
const BACKDROP_HEIGHT_FRACTION = 0.72;

/**
 * Width to request a 16:9 backdrop at so it covers its band at this window
 * size (BAD-677). The art is drawn `object-fit: cover` across the window
 * width and up to 72 % of its height; decoding more pixels than that costs
 * memory and paint time on integrated graphics for no visible gain. Rounded
 * up to 320 px steps so small resizes do not refetch, between 640 and 1920.
 * At 1920x1080 and larger windows this is the old fixed 1920.
 */
export function backdropWidthFor(viewportWidth: number, viewportHeight: number, dpr: number): number {
  const ratio = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  const need =
    Math.max(viewportWidth, (viewportHeight * BACKDROP_HEIGHT_FRACTION * 16) / 9) * ratio;
  if (!Number.isFinite(need) || need <= 0) return BACKDROP_MAX_WIDTH;
  const stepped = Math.ceil(need / BACKDROP_STEP) * BACKDROP_STEP;
  return Math.min(BACKDROP_MAX_WIDTH, Math.max(BACKDROP_MIN_WIDTH, stepped));
}

/** 16:9 height for a backdrop width. */
export function backdropHeightFor(width: number): number {
  return Math.round((width * 9) / 16);
}
