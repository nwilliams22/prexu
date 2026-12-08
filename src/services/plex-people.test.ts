import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  getPlexPersonByName,
  getPlexPersonCredits,
  pickKnownFor,
  plexIdFromGuid,
  resetPlexPeopleCache,
} from "./plex-people";

const mockFetch = vi.fn();

vi.mock("./plex-api", () => ({
  getPlexTvHeaders: () => Promise.resolve({ Accept: "application/json", "X-Plex-Token": "acct" }),
  timedFetch: (...args: unknown[]) => mockFetch(...args),
}));

function json(data: unknown, status = 200) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(data) });
}

// Shapes trimmed from real discover.provider.plex.tv responses (2026-12-08).
const SEARCH = {
  MediaContainer: {
    SearchResults: [
      {
        id: "people",
        SearchResult: [
          { Directory: { metadataId: "5d7768322ec6b5001f6bb740", title: "Jemaine Clement", type: "person" } },
          { Directory: { metadataId: "5d776b70f617c900201760d4", title: "Jermaine Fowler", type: "person" } },
        ],
      },
    ],
  },
};
const PERSON = {
  MediaContainer: {
    Metadata: [
      {
        birthPlace: "Washington, District of Columbia, USA",
        bornAt: "1988-05-16",
        knownFor: "Acting",
        ratingKey: "5d776b70f617c900201760d4",
        summary: "Jermaine Fowler (born May 16, 1988) is an American actor.",
        thumb: "https://metadata-static.plex.tv/c/people/x.jpg",
        title: "Jermaine Fowler",
        type: "person",
      },
    ],
  },
};
const CREDITS = {
  MediaContainer: {
    CreditGroup: [
      {
        type: "actor",
        Credit: [
          { role: "Josh", Metadata: { ratingKey: "a1", title: "Faces of Death", type: "movie", year: 2026, imdbRatingCount: 12200 } },
          { role: "Semmi", Metadata: { ratingKey: "a2", title: "Coming 2 America", type: "movie", year: 2021, imdbRatingCount: 90000 } },
          { role: "Himself", Metadata: { ratingKey: "a3", title: "Talk Show", type: "show", year: 2019, imdbRatingCount: 999999 } },
          { role: "Josh", Metadata: { ratingKey: "a1", title: "Faces of Death", type: "movie", year: 2026 } },
          { role: "Ep", Metadata: { ratingKey: "a4", title: "An Episode", type: "episode", year: 2020 } },
        ],
      },
      { type: "producer", Credit: [{ Metadata: { ratingKey: "p1", title: "Produced", type: "movie", year: 2022 } }] },
    ],
  },
};

beforeEach(() => {
  mockFetch.mockReset();
  resetPlexPeopleCache();
});

describe("getPlexPersonByName", () => {
  it("picks the exact name match and maps the detail", async () => {
    mockFetch.mockImplementation((url: string) =>
      url.includes("/library/search") ? json(SEARCH) : json(PERSON),
    );
    const p = await getPlexPersonByName("acct", "Jermaine Fowler");
    expect(p).toMatchObject({
      id: "5d776b70f617c900201760d4",
      bornAt: "1988-05-16",
      birthPlace: "Washington, District of Columbia, USA",
      thumb: "https://metadata-static.plex.tv/c/people/x.jpg",
    });
    expect(mockFetch.mock.calls[1]![0]).toBe(
      "https://discover.provider.plex.tv/library/people/5d776b70f617c900201760d4",
    );
  });

  it("returns null rather than guessing when no name matches", async () => {
    mockFetch.mockReturnValue(json(SEARCH));
    expect(await getPlexPersonByName("acct", "Someone Else")).toBeNull();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  it("does not cache a failure", async () => {
    mockFetch.mockReturnValueOnce(json({}, 503));
    await expect(getPlexPersonByName("acct", "Jermaine Fowler")).rejects.toThrow();
    mockFetch.mockImplementation((url: string) =>
      url.includes("/library/search") ? json(SEARCH) : json(PERSON),
    );
    expect(await getPlexPersonByName("acct", "Jermaine Fowler")).not.toBeNull();
  });
});

describe("getPlexPersonCredits", () => {
  it("keeps acting movie/show credits, deduped, newest first", async () => {
    mockFetch.mockReturnValue(json(CREDITS));
    const credits = await getPlexPersonCredits("acct", "5d776b70f617c900201760d4");
    expect(credits.map((c) => c.id)).toEqual(["a1", "a2", "a3"]);
  });

  it("Known For ranks by rating count and skips self appearances", async () => {
    mockFetch.mockReturnValue(json(CREDITS));
    const credits = await getPlexPersonCredits("acct", "x");
    expect(pickKnownFor(credits).map((c) => c.title)).toEqual(["Coming 2 America", "Faces of Death"]);
  });
});

describe("plexIdFromGuid", () => {
  it("extracts Plex-agent ids and ignores other agents", () => {
    expect(plexIdFromGuid("plex://movie/5d776b70f617c900201760d4")).toBe("5d776b70f617c900201760d4");
    expect(plexIdFromGuid("plex://show/abc")).toBe("abc");
    expect(plexIdFromGuid("local://2")).toBeNull();
    expect(plexIdFromGuid(undefined)).toBeNull();
  });
});
