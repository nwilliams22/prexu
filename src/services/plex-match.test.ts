import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  clearMatchCastCache,
  fetchMatchCast,
  getAgentForType,
  normalizeMatchScore,
  normalizeMatchTitle,
  orderMatchResults,
} from "./plex-match";

describe("getAgentForType", () => {
  it('returns movie agent for "movie"', () => {
    expect(getAgentForType("movie")).toBe("tv.plex.agents.movie");
  });

  it('returns series agent for "show"', () => {
    expect(getAgentForType("show")).toBe("tv.plex.agents.series");
  });

  it('returns series agent for "episode"', () => {
    expect(getAgentForType("episode")).toBe("tv.plex.agents.series");
  });

  it('returns series agent for "season"', () => {
    expect(getAgentForType("season")).toBe("tv.plex.agents.series");
  });

  it("returns movie agent as default for unknown type", () => {
    expect(getAgentForType("unknown")).toBe("tv.plex.agents.movie");
  });
});

describe("normalizeMatchScore", () => {
  it("keeps an integer percent", () => {
    expect(normalizeMatchScore(87)).toBe(87);
  });

  it("turns a 0-1 fraction into a percent", () => {
    expect(normalizeMatchScore(0.92)).toBe(92);
  });

  it("reads a numeric string", () => {
    expect(normalizeMatchScore("75")).toBe(75);
  });

  it("caps at 100", () => {
    expect(normalizeMatchScore(140)).toBe(100);
  });

  it("returns null when the server sent no usable score", () => {
    expect(normalizeMatchScore(undefined)).toBeNull();
    expect(normalizeMatchScore(null)).toBeNull();
    expect(normalizeMatchScore("n/a")).toBeNull();
    expect(normalizeMatchScore(-1)).toBeNull();
  });
});

describe("orderMatchResults", () => {
  const r = (guid: string, name: string) => ({ guid, name, year: 2013, score: null });

  it("moves exact-title matches first and keeps Plex order otherwise", () => {
    const out = orderMatchResults(
      [r("a", "Dark Skies"), r("b", "Sharknado"), r("c", "Dark Skies"), r("d", "Manila Skies")],
      "dark skies",
    );
    expect(out.map((x) => x.guid)).toEqual(["a", "c", "b", "d"]);
  });

  it("ignores accents and punctuation", () => {
    expect(normalizeMatchTitle("Amélie!")).toBe(normalizeMatchTitle("amelie"));
  });

  it("leaves the order alone for an IMDb-style query", () => {
    const list = [r("a", "Sharknado"), r("b", "Dark Skies")];
    expect(orderMatchResults(list, "imdb-tt2387433").map((x) => x.guid)).toEqual(["a", "b"]);
  });
});

describe("fetchMatchCast", () => {
  beforeEach(() => clearMatchCastCache());
  afterEach(() => vi.unstubAllGlobals());

  it("returns null for a guid it cannot look up exactly", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await fetchMatchCast("local://12", null)).toBeNull();
    expect(await fetchMatchCast("com.plexapp.agents.imdb://tt1?lang=en", null)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects an answer for a different candidate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            MediaContainer: {
              Metadata: [{ guid: "plex://movie/000000000000000000000000", Role: [{ tag: "Wrong" }] }],
            },
          }),
        ),
      ),
    );
    expect(await fetchMatchCast("plex://movie/5d7769b351dd69001fe1a85f", null)).toBeNull();
  });

  it("returns the first three names", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            MediaContainer: {
              Metadata: [
                {
                  guid: "plex://show/5d9c08777b5c2e001e65d093",
                  Role: [{ tag: "A" }, { tag: "" }, { tag: "B" }, { tag: "C" }, { tag: "D" }],
                },
              ],
            },
          }),
        ),
      ),
    );
    expect(await fetchMatchCast("plex://show/5d9c08777b5c2e001e65d093", null)).toEqual(["A", "B", "C"]);
  });
});
