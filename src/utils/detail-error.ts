/**
 * User-facing copy for a Details page that failed to load (prexu-0tzj).
 *
 * The raw fetch error ("Plex API error: 404 Not Found") is for logs, not
 * people. A 404 — or a 200 with no metadata — means the item is gone from
 * the server, so say that plainly. Other failures keep a generic message.
 */
export const DETAIL_MISSING_MESSAGE = "This item is no longer on the server.";
export const DETAIL_LOAD_FAILED_MESSAGE =
  "This item couldn't be loaded. Check your connection and try again.";

export function detailLoadErrorMessage(err: unknown): string {
  // Duck-typed on `status` so it works for PlexApiError without importing it.
  const status =
    typeof err === "object" && err !== null && "status" in err
      ? (err as { status: unknown }).status
      : undefined;
  if (status === 404) return DETAIL_MISSING_MESSAGE;
  if (err instanceof Error && err.message.startsWith("No metadata found")) {
    return DETAIL_MISSING_MESSAGE;
  }
  return err instanceof Error && err.message ? err.message : DETAIL_LOAD_FAILED_MESSAGE;
}
