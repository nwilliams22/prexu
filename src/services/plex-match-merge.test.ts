import { beforeEach, describe, expect, it, vi } from "vitest";
import { applyMatchAndResolve } from "./plex-match";
import { timedFetch } from "./plex-api";

vi.mock("./plex-api", () => ({
  getServerHeaders: vi.fn().mockResolvedValue({}),
  timedFetch: vi.fn(),
}));
vi.mock("./logger", () => ({ logger: { warn: vi.fn() } }));
const fetch = vi.mocked(timedFetch);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const apply = () => applyMatchAndResolve("https://qa.invalid", "test", "old", "plex://movie/target", "Target", 2015);
beforeEach(() => {
  fetch.mockReset();
  fetch.mockResolvedValueOnce(json({ MediaContainer: { Metadata: [{ librarySectionID: 3 }] } }));
});
describe("match completion", () => {
  it("refreshes a normal match and keeps its key", async () => {
    fetch.mockResolvedValueOnce(json({})).mockResolvedValueOnce(json({}));
    await expect(apply()).resolves.toEqual({ ratingKey: "old", sectionId: "3" });
    expect(fetch.mock.calls[2]?.[0]).toContain("/old/refresh");
  });
  it("resolves a merged item by exact guid within the original section", async () => {
    fetch.mockResolvedValueOnce(json({})).mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({ MediaContainer: { Metadata: [
        { ratingKey: "wrong", guid: "plex://movie/other" },
        { ratingKey: "survivor", guid: "plex://movie/target" },
      ] } }));
    await expect(apply()).resolves.toEqual({ ratingKey: "survivor", sectionId: "3" });
    const url = new URL(String(fetch.mock.calls[3]?.[0]));
    expect(url.pathname).toBe("/library/sections/3/all");
    expect(url.searchParams.get("guid")).toBe("plex://movie/target");
    expect(fetch.mock.calls.filter(([url]) => String(url).includes("/match?"))).toHaveLength(1);
  });
  it("preserves match success when the survivor is unavailable", async () => {
    fetch.mockResolvedValueOnce(json({})).mockResolvedValueOnce(json({}, 404))
      .mockResolvedValueOnce(json({ MediaContainer: { Metadata: [{ ratingKey: "wrong", guid: "other" }] } }));
    await expect(apply()).resolves.toEqual({ ratingKey: null, sectionId: "3" });
  });
  it("preserves match success after a network failure during refresh", async () => {
    fetch.mockResolvedValueOnce(json({})).mockRejectedValueOnce(new Error("offline"));
    await expect(apply()).resolves.toEqual({ ratingKey: null, sectionId: "3" });
  });
  it("still rejects a failed match without refreshing", async () => {
    fetch.mockResolvedValueOnce(json({}, 403));
    await expect(apply()).rejects.toThrow("Apply match failed: 403");
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});
