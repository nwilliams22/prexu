import { getOnDeck, getRecentlyAddedShows, RECENT_SHOWS_FALLBACK_EPISODES } from "./items";
import type { LibrarySection } from "../../types/library";
import { cacheClear } from "../api-cache";

vi.mock("../plex-api", () => ({
  serverFetch: vi.fn(),
}));

vi.mock("../logger", () => ({
  logger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    trace: vi.fn(),
  },
}));

import { serverFetch } from "../plex-api";
import { logger } from "../logger";

const mockServerFetch = vi.mocked(serverFetch);
const mockLoggerDebug = vi.mocked(logger.debug);

function jsonResponse(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    json: () => Promise.resolve(data),
    text: () => Promise.resolve(JSON.stringify(data)),
  } as Response;
}

const SERVER = "https://plex.example.com:32400";
const TOKEN = "test-token";

describe("getOnDeck", () => {
  beforeEach(() => {
    mockServerFetch.mockReset();
    mockLoggerDebug.mockReset();
    cacheClear();
  });

  it("returns the onDeck items unchanged", async () => {
    mockServerFetch.mockResolvedValueOnce(
      jsonResponse({
        MediaContainer: {
          size: 1,
          Metadata: [{ ratingKey: "66324", type: "episode", viewOffset: 280_000 }],
        },
      }),
    );

    const result = await getOnDeck(SERVER, TOKEN);

    expect(result).toMatchObject([
      { ratingKey: "66324", type: "episode", viewOffset: 280_000 },
    ]);
  });

  // prexu-ix52: this is the "viewOffset received by each deck refetch" line
  // called for in the audit — it's what lets a hardware run confirm whether
  // a deck refetch landed before or after PMS finished ingesting a stop
  // write, by comparing this against "final offset sent at stop" in
  // plex-playback.ts / useTimelineReporting.ts.
  it("logs the ratingKey + viewOffset of every item on each refetch", async () => {
    mockServerFetch.mockResolvedValueOnce(
      jsonResponse({
        MediaContainer: {
          size: 2,
          Metadata: [
            { ratingKey: "66324", type: "episode", viewOffset: 280_000 },
            { ratingKey: "77001", type: "movie" }, // no viewOffset — should log 0
          ],
        },
      }),
    );

    await getOnDeck(SERVER, TOKEN);

    expect(mockLoggerDebug).toHaveBeenCalledWith(
      "api",
      "onDeck refetch viewOffsets",
      {
        items: [
          { ratingKey: "66324", viewOffset: 280_000 },
          { ratingKey: "77001", viewOffset: 0 },
        ],
      },
    );
  });

  it("logs an empty items array when onDeck is empty", async () => {
    mockServerFetch.mockResolvedValueOnce(
      jsonResponse({ MediaContainer: { size: 0, Metadata: [] } }),
    );

    await getOnDeck(SERVER, TOKEN);

    expect(mockLoggerDebug).toHaveBeenCalledWith(
      "api",
      "onDeck refetch viewOffsets",
      { items: [] },
    );
  });
});

describe('recent section requests', () => {
  it('paints one library before a slower library finishes and merges newest first', async () => {
    const { getRecentlyAddedBySection } = await import('./items');
    let finishSlow!: (response: Response) => void;
    mockServerFetch.mockReset();
    mockServerFetch.mockImplementation((_uri, _token, path) => path.includes('/slow/')
      ? new Promise(resolve => { finishSlow = resolve; })
      : Promise.resolve(jsonResponse({ MediaContainer: { Metadata: [{ ratingKey: '1', type: 'episode', addedAt: 10 }] } })));
    const progress = vi.fn();
    const result = getRecentlyAddedBySection(SERVER, TOKEN, [
      { key: 'fast', type: 'show', title: 'QA fast' },
      { key: 'slow', type: 'show', title: 'QA slow' },
    ] as import('../../types/library').LibrarySection[], 30, progress);
    await vi.waitFor(() => expect(progress).toHaveBeenCalledOnce());
    expect(progress.mock.calls[0]![0].map((x: {ratingKey: string}) => x.ratingKey)).toEqual(['1']);
    finishSlow(jsonResponse({ MediaContainer: { Metadata: [{ ratingKey: '2', type: 'episode', addedAt: 20 }] } }));
    expect((await result).map(x => x.ratingKey)).toEqual(['2', '1']);
    expect(mockServerFetch.mock.calls[0]![2]).toContain('/recentlyAdded?type=4&X-Plex-Container-Start=0&X-Plex-Container-Size=30');
  });
});

// BAD-705: Recently Added TV comes from the Home hub, which Plex has
// grouped, with a raw-episode fallback when the hub request fails.
describe("getRecentlyAddedShows", () => {
  const tv = (key: string) => ({ key, title: `TV ${key}`, type: "show" } as LibrarySection);
  const container = (Metadata: unknown[]) => jsonResponse({ MediaContainer: { size: Metadata.length, Metadata } });

  beforeEach(() => {
    mockServerFetch.mockReset();
    cacheClear();
  });

  it("asks the grouped hub for each show section and keeps its order", async () => {
    mockServerFetch.mockResolvedValueOnce(
      container([
        { ratingKey: "s1", type: "show", title: "Bulk", addedAt: 10 },
        { ratingKey: "e1", type: "episode", title: "Ep", addedAt: 50 },
      ]),
    );

    const result = await getRecentlyAddedShows(SERVER, TOKEN, [
      tv("2"),
      { key: "1", title: "Movies", type: "movie" } as LibrarySection,
    ]);

    expect(mockServerFetch).toHaveBeenCalledTimes(1);
    const path = mockServerFetch.mock.calls[0]![2] as string;
    expect(path).toMatch(/^\/hubs\/home\/recentlyAdded\?/);
    expect(path).toContain("type=2");
    expect(path).toContain("sectionID=2");
    expect(path).toContain("X-Plex-Container-Size=30");
    expect(result.map((i) => i.ratingKey)).toEqual(["s1", "e1"]);
  });

  it("merges several sections newest first", async () => {
    mockServerFetch.mockImplementation(async (_u, _t, path) =>
      (path as string).includes("sectionID=2")
        ? container([{ ratingKey: "a", type: "show", addedAt: 30 }, { ratingKey: "b", type: "season", addedAt: 10 }])
        : container([{ ratingKey: "c", type: "episode", addedAt: 20 }]),
    );

    const result = await getRecentlyAddedShows(SERVER, TOKEN, [tv("2"), tv("7")]);

    expect(result.map((i) => i.ratingKey)).toEqual(["a", "c", "b"]);
  });

  it("falls back to the newest episodes for a section whose hub request fails", async () => {
    mockServerFetch.mockImplementation(async (_u, _t, path) =>
      (path as string).startsWith("/hubs/")
        ? jsonResponse({}, 500)
        : container([{ ratingKey: "e9", type: "episode", grandparentRatingKey: "g", addedAt: 5 }]),
    );

    const result = await getRecentlyAddedShows(SERVER, TOKEN, [tv("2")]);

    const fallbackPath = mockServerFetch.mock.calls[1]![2] as string;
    expect(fallbackPath).toBe(
      `/library/sections/2/all?type=4&sort=addedAt:desc&X-Plex-Container-Start=0&X-Plex-Container-Size=${RECENT_SHOWS_FALLBACK_EPISODES}`,
    );
    expect(result.map((i) => i.ratingKey)).toEqual(["e9"]);
  });

  it("rejects when both the hub and the fallback fail", async () => {
    mockServerFetch.mockResolvedValue(jsonResponse({}, 500));
    await expect(getRecentlyAddedShows(SERVER, TOKEN, [tv("2")])).rejects.toThrow(/500/);
  });

  it("reports each finished section through onProgress", async () => {
    mockServerFetch.mockResolvedValueOnce(container([{ ratingKey: "s1", type: "show", addedAt: 1 }]));
    const progress: string[][] = [];
    await getRecentlyAddedShows(SERVER, TOKEN, [tv("2")], (items) => progress.push(items.map((i) => i.ratingKey)));
    expect(progress).toEqual([["s1"]]);
  });
});
