/**
 * Cache keys for the Home (Dashboard) rows, shared by useDashboard,
 * dashboardPrefetch and App.tsx's splash gate.
 */

import { cacheInvalidate } from "../services/api-cache";

export type DashboardCacheSection = "movies" | "shows" | "deck";

/**
 * BAD-705 changed how the TV row is fetched: rows saved under the old key
 * held as few as five shows. The `v2` key means a persisted old row is
 * never read back. The key still starts with `dashboard:` and ends with
 * `:shows`, which is what cache-invalidators.ts matches on.
 */
const LEGACY_SHOWS_KEY = (uri: string) => `dashboard:${uri}:shows`;

export function dashboardCacheKey(uri: string, section: DashboardCacheSection): string {
  return section === "shows" ? `dashboard:v2:${uri}:shows` : `dashboard:${uri}:${section}`;
}

/** Remove the pre-BAD-705 TV row for `uri` from memory and localStorage. */
export function dropLegacyShowsCache(uri: string): void {
  cacheInvalidate(LEGACY_SHOWS_KEY(uri));
}
