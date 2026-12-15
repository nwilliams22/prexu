import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useFixMatch } from "./useFixMatch";
import { applyMatchAndResolve } from "../services/plex-match";
vi.mock("./useAuth", () => ({ useAuth: () => ({ server: { uri: "qa", accessToken: "test" } }) }));
vi.mock("../services/api-cache", () => ({ cacheInvalidate: vi.fn() }));
vi.mock("../services/plex-match", () => ({ applyMatchAndResolve: vi.fn() }));
beforeEach(() => vi.clearAllMocks());
it("submits once for same-tick clicks and stays locked after success", async () => {
  let complete!: (value: { ratingKey: string; sectionId: string }) => void;
  vi.mocked(applyMatchAndResolve).mockReturnValue(new Promise((resolve) => { complete = resolve; }));
  const { result } = renderHook(() => useFixMatch("old"));
  await act(async () => {
    const first = result.current.applyMatch("guid", "Movie");
    expect(await result.current.applyMatch("guid", "Movie")).toBeNull();
    complete({ ratingKey: "new", sectionId: "1" });
    expect(await first).toEqual({ ratingKey: "new", sectionId: "1" });
  });
  await act(async () => { expect(await result.current.applyMatch("guid", "Movie")).toBeNull(); });
  expect(applyMatchAndResolve).toHaveBeenCalledTimes(1);
  expect(result.current.applyError).toBeNull();
});
it("permits retry when the match itself fails", async () => {
  vi.mocked(applyMatchAndResolve).mockRejectedValueOnce(new Error("denied"))
    .mockResolvedValueOnce({ ratingKey: "old", sectionId: "1" });
  const { result } = renderHook(() => useFixMatch("old"));
  await act(async () => { await result.current.applyMatch("guid", "Movie"); });
  expect(result.current.applyError).toBe("denied");
  await act(async () => { await result.current.applyMatch("guid", "Movie"); });
  expect(applyMatchAndResolve).toHaveBeenCalledTimes(2);
  expect(result.current.applyError).toBeNull();
});
