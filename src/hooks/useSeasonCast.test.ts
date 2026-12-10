import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useSeasonCast } from "./useSeasonCast";
import { cacheClear } from "../services/api-cache";
import type { PlexEpisode, PlexRole } from "../types/library";

const mockGetItemsMetadata = vi.fn();
vi.mock("../services/plex-library", () => ({
  getItemsMetadata: (...args: unknown[]) => mockGetItemsMetadata(...args),
}));

const server = { uri: "https://plex.test", accessToken: "token" };

const showRoles: PlexRole[] = [
  { tag: "Ada", role: "Inspector", thumb: "/ada.jpg" },
  { tag: "Ben", role: "Doctor", thumb: "/ben.jpg" },
  { tag: "Dev", role: "Captain", thumb: "/dev.jpg" },
];

/** A season's trimmed episode list: bare names only, like Plex's /children. */
function trimmedEpisodes(count: number, names: string[]): PlexEpisode[] {
  return Array.from({ length: count }, (_, i) => ({
    ratingKey: `e${i + 1}`,
    type: "episode",
    Role: names.map((tag) => ({ tag })),
  })) as unknown as PlexEpisode[];
}

describe("useSeasonCast", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    cacheClear();
  });

  it("single-season show: uses the show's full cast and makes no extra request", () => {
    const { result } = renderHook(() =>
      useSeasonCast({ server, episodes: trimmedEpisodes(8, ["Ada"]), showRoles, singleSeason: true }),
    );
    expect(result.current).toEqual(showRoles);
    expect(mockGetItemsMetadata).not.toHaveBeenCalled();
  });

  it("several seasons: shows the show cast at once, then this season's people from one batched request", async () => {
    let resolve!: (eps: unknown[]) => void;
    mockGetItemsMetadata.mockReturnValue(new Promise((r) => (resolve = r)));
    const episodes = trimmedEpisodes(25, ["Dev"]);

    const { result } = renderHook(() =>
      useSeasonCast({ server, episodes, showRoles, singleSeason: false }),
    );

    // Immediately: never empty or initials-only — the season's person first, with photo.
    expect(result.current.map((r) => r.tag)).toEqual(["Dev", "Ada", "Ben"]);
    expect(result.current[0]).toMatchObject({ role: "Captain", thumb: "/dev.jpg" });

    // One request for all 25 episodes.
    expect(mockGetItemsMetadata).toHaveBeenCalledTimes(1);
    expect(mockGetItemsMetadata.mock.calls[0]![2]).toHaveLength(25);

    resolve(
      episodes.map((e) => ({
        ratingKey: e.ratingKey,
        Role: [
          { tag: "Dev", role: "Captain", thumb: "/dev.jpg" },
          { tag: "Guest", role: "Ferryman", thumb: "/guest.jpg" },
        ],
      })),
    );
    await waitFor(() => expect(result.current.map((r) => r.tag)).toEqual(["Dev", "Guest"]));
  });

  it("keeps the initial cast when the full metadata fails to load", async () => {
    mockGetItemsMetadata.mockRejectedValue(new Error("offline"));
    const { result } = renderHook(() =>
      useSeasonCast({ server, episodes: trimmedEpisodes(3, ["Ben"]), showRoles, singleSeason: false }),
    );
    await waitFor(() => expect(mockGetItemsMetadata).toHaveBeenCalled());
    expect(result.current.map((r) => r.tag)).toEqual(["Ben", "Ada", "Dev"]);
  });

  it("show with no cast: trimmed names first, then photos from the full metadata", async () => {
    mockGetItemsMetadata.mockResolvedValue([
      { ratingKey: "e1", Role: [{ tag: "Ada", role: "Inspector", thumb: "/ada.jpg" }] },
    ]);
    const { result } = renderHook(() =>
      useSeasonCast({ server, episodes: trimmedEpisodes(1, ["Ada"]), showRoles: undefined, singleSeason: true }),
    );
    expect(result.current).toEqual([{ tag: "Ada" }]);
    await waitFor(() => expect(result.current[0]).toMatchObject({ thumb: "/ada.jpg" }));
  });

  it("reuses a refined cast on revisit without another request", async () => {
    mockGetItemsMetadata.mockResolvedValue([{ ratingKey: "e1", Role: [{ tag: "Ada", role: "Inspector" }] }]);
    const episodes = trimmedEpisodes(1, ["Ada"]);
    const first = renderHook(() => useSeasonCast({ server, episodes, showRoles, singleSeason: false }));
    await waitFor(() => expect(first.result.current).toHaveLength(1));
    first.unmount();

    const second = renderHook(() => useSeasonCast({ server, episodes, showRoles, singleSeason: false }));
    await waitFor(() => expect(second.result.current).toHaveLength(1));
    expect(mockGetItemsMetadata).toHaveBeenCalledTimes(1);
  });
});
