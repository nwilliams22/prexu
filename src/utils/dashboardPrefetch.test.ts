import type { ServerData } from "../types/plex";
import type { LibrarySection } from "../types/library";

vi.mock("../services/plex-library", () => ({
  getLibrarySections: vi.fn(),
  getRecentlyAddedBySection: vi.fn(),
  getRecentlyAddedShows: vi.fn(),
  getOnDeck: vi.fn(),
}));

vi.mock("../services/api-cache", () => ({
  cacheSet: vi.fn(),
  cacheInvalidate: vi.fn(),
}));

vi.mock("../services/logger", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    trace: vi.fn(),
  },
}));

import * as plexLibrary from "../services/plex-library";
import { cacheSet, cacheInvalidate } from "../services/api-cache";
import {
  prefetchDashboardData,
  __resetDashboardPrefetchForTests,
} from "./dashboardPrefetch";

const mockPlexLibrary = vi.mocked(plexLibrary);
const mockCacheSet = vi.mocked(cacheSet);
const mockCacheInvalidate = vi.mocked(cacheInvalidate);

const server: ServerData = {
  name: "Server",
  clientIdentifier: "server-id",
  accessToken: "server-token",
  uri: "https://server:32400",
};

const sections: LibrarySection[] = [
  { key: "1", title: "Movies", type: "movie" } as LibrarySection,
  { key: "2", title: "Shows", type: "show" } as LibrarySection,
];

describe("prefetchDashboardData", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    __resetDashboardPrefetchForTests();
    mockPlexLibrary.getLibrarySections.mockResolvedValue(sections);
    mockPlexLibrary.getRecentlyAddedBySection.mockResolvedValue([]);
    mockPlexLibrary.getRecentlyAddedShows.mockResolvedValue([]);
    mockPlexLibrary.getOnDeck.mockResolvedValue([]);
  });

  it("fetches sections then the three dependent lists, caching each", async () => {
    const handle = prefetchDashboardData(server);

    await Promise.all([handle.sectionsSettled, handle.movies, handle.shows, handle.deck]);

    expect(mockPlexLibrary.getLibrarySections).toHaveBeenCalledWith(
      server.uri,
      server.accessToken,
    );
    expect(mockCacheSet).toHaveBeenCalledWith(
      `library-sections:${server.uri}`,
      sections,
      30 * 60 * 1000,
      true,
    );
    expect(mockCacheSet).toHaveBeenCalledWith(
      `dashboard:${server.uri}:movies`,
      [],
      60 * 60 * 1000,
      true,
    );
    expect(mockCacheSet).toHaveBeenCalledWith(
      `dashboard:v2:${server.uri}:shows`,
      [],
      60 * 60 * 1000,
      true,
    );
    expect(mockCacheSet).toHaveBeenCalledWith(
      `dashboard:${server.uri}:deck`,
      [],
      60 * 60 * 1000,
      true,
    );
    expect(await handle.sectionsSettled).toBe(true);
  });

  // BAD-705: the splash prefetch must use the same TV fetch and grouping as
  // useDashboard, or the row changes once the splash screen is gone.
  it("fetches TV from the grouped hub path and drops the old five-show row", async () => {
    const hubItems = [
      { ratingKey: "10", type: "show", title: "Bulk Show", thumb: "/t/10", leafCount: 40, addedAt: 5 },
      { ratingKey: "20", type: "season", parentRatingKey: "21", parentTitle: "Other", index: 2, leafCount: 8, title: "Season 2", thumb: "/t/20", addedAt: 9 },
    ];
    mockPlexLibrary.getRecentlyAddedShows.mockResolvedValue(hubItems as never);

    const handle = prefetchDashboardData(server);
    await handle.shows;

    expect(mockPlexLibrary.getRecentlyAddedShows).toHaveBeenCalledWith(
      server.uri, server.accessToken, [sections[1]],
    );
    expect(mockPlexLibrary.getRecentlyAddedBySection).toHaveBeenCalledTimes(1);
    expect(mockCacheInvalidate).toHaveBeenCalledWith(`dashboard:${server.uri}:shows`);
    const showsCall = mockCacheSet.mock.calls.find(([key]) => key === `dashboard:v2:${server.uri}:shows`);
    // Hub order kept (the show first, despite its older addedAt).
    expect((showsCall![1] as { groupKey: string }[]).map((g) => g.groupKey)).toEqual(["10", "21"]);
  });

  it("dedupes concurrent calls for the same server URI into a single network request", async () => {
    const handle1 = prefetchDashboardData(server);
    const handle2 = prefetchDashboardData(server);

    expect(handle1).toBe(handle2);
    await Promise.all([handle1.movies, handle1.shows, handle1.deck]);
    expect(mockPlexLibrary.getLibrarySections).toHaveBeenCalledTimes(1);
  });

  it("resolves sectionsSettled to false and settles movies/shows/deck without hanging when sections fetch fails", async () => {
    mockPlexLibrary.getLibrarySections.mockRejectedValue(new Error("network down"));

    const handle = prefetchDashboardData(server);

    const ok = await handle.sectionsSettled;
    expect(ok).toBe(false);
    // Never reject and never hang — resolve promptly even though sections failed.
    await Promise.all([handle.movies, handle.shows, handle.deck]);
    expect(mockPlexLibrary.getRecentlyAddedBySection).not.toHaveBeenCalled();
  });

  it("starts a fresh fetch for a different server URI", async () => {
    const otherServer: ServerData = { ...server, uri: "https://other:32400" };

    const handle1 = prefetchDashboardData(server);
    await Promise.all([handle1.movies, handle1.shows, handle1.deck]);

    const handle2 = prefetchDashboardData(otherServer);
    await Promise.all([handle2.movies, handle2.shows, handle2.deck]);

    expect(mockPlexLibrary.getLibrarySections).toHaveBeenCalledTimes(2);
    expect(mockPlexLibrary.getLibrarySections).toHaveBeenNthCalledWith(
      2,
      otherServer.uri,
      otherServer.accessToken,
    );
  });
});
