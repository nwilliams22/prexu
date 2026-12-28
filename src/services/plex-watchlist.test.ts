import { beforeEach, describe, expect, it, vi } from "vitest";

const mockFetch = vi.fn();
vi.mock("./plex-api", () => ({
  getPlexTvHeaders: async (token: string) => ({ "X-Plex-Token": token }),
  timedFetch: (...args: unknown[]) => mockFetch(...args),
}));

import { getWatchlist, setOnWatchlist, watchlistTarget } from "./plex-watchlist";

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const movie = (n: number) => ({ ratingKey: `m${n}`, type: "movie", title: `Movie ${n}`, year: 2000 });

beforeEach(() => {
  mockFetch.mockReset();
});

describe("getWatchlist", () => {
  it("pages through the whole list and keeps Plex's order", async () => {
    const all = Array.from({ length: 130 }, (_, i) => movie(i));
    mockFetch.mockImplementation(async (url: string) => {
      const start = Number(new URL(url).searchParams.get("X-Plex-Container-Start"));
      return reply({ MediaContainer: { totalSize: 130, Metadata: all.slice(start, start + 100) } });
    });
    const list = await getWatchlist("tok");
    expect(list.map((e) => e.id)).toEqual(all.map((m) => m.ratingKey));
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[0]![0]).toContain("sort=watchlistedAt%3Adesc");
    expect(mockFetch.mock.calls[0]![0]).not.toContain("tok");
  });

  it("stops when the service ignores paging and repeats itself", async () => {
    const page = Array.from({ length: 100 }, (_, i) => movie(i));
    mockFetch.mockImplementation(async () => reply({ MediaContainer: { totalSize: 500, Metadata: page } }));
    expect(await getWatchlist("tok")).toHaveLength(100);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });

  it("skips entries it cannot use", async () => {
    mockFetch.mockResolvedValue(reply({ MediaContainer: { Metadata: [movie(1), { ratingKey: "x", type: "episode", title: "E" }, { type: "movie" }] } }));
    expect((await getWatchlist("tok")).map((e) => e.id)).toEqual(["m1"]);
  });

  it("treats a missing list as empty but a wrong shape or status as an error", async () => {
    mockFetch.mockResolvedValueOnce(reply({ MediaContainer: { totalSize: 0 } }));
    expect(await getWatchlist("tok")).toEqual([]);
    mockFetch.mockResolvedValueOnce(reply({}));
    await expect(getWatchlist("tok")).rejects.toThrow("unexpected");
    mockFetch.mockResolvedValueOnce(reply({}, 401));
    await expect(getWatchlist("tok")).rejects.toThrow("401");
  });
});

describe("setOnWatchlist", () => {
  it("sends the matching action and rejects on a refusal", async () => {
    mockFetch.mockResolvedValue(new Response("", { status: 200 }));
    await setOnWatchlist("tok", "a b", true);
    await setOnWatchlist("tok", "a b", false);
    expect(mockFetch.mock.calls.map(([url, init]) => [new URL(url).pathname + new URL(url).search, init.method])).toEqual([
      ["/actions/addToWatchlist?ratingKey=a%20b", "PUT"],
      ["/actions/removeFromWatchlist?ratingKey=a%20b", "PUT"],
    ]);
    mockFetch.mockResolvedValue(new Response("", { status: 404 }));
    await expect(setOnWatchlist("tok", "a", true)).rejects.toThrow("404");
  });
});

describe("watchlistTarget", () => {
  it("uses the movie or show itself", () => {
    expect(watchlistTarget({ type: "movie", guid: "plex://movie/abc", title: "M", year: 1999 })).toEqual({
      id: "abc", type: "movie", title: "M", year: 1999, viaShow: false,
    });
  });

  it("uses the show for an episode or season", () => {
    const show = { id: "s1", type: "show", title: "Show", viaShow: true };
    expect(watchlistTarget({ type: "episode", guid: "plex://episode/e", grandparentGuid: "plex://show/s1", grandparentTitle: "Show", title: "Pilot", year: 2001 })).toMatchObject(show);
    expect(watchlistTarget({ type: "season", guid: "plex://season/x", parentGuid: "plex://show/s1", parentTitle: "Show", title: "Season 1" })).toMatchObject(show);
  });

  it.each([
    { type: "movie", guid: "local://12" },
    { type: "movie", guid: "com.plexapp.agents.imdb://tt1" },
    { type: "movie" },
    { type: "episode", guid: "plex://episode/e" },
    { type: "collection", guid: "plex://movie/abc" },
  ])("is null for what Plex cannot list: %o", (item) => {
    expect(watchlistTarget({ title: "T", ...item })).toBeNull();
  });
});
