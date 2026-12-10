import { describe, it, expect } from "vitest";
import { getAgentForType, normalizeMatchScore } from "./plex-match";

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
