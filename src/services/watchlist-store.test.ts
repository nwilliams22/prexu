import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const get = vi.fn();
const set = vi.fn();
vi.mock("./plex-watchlist", () => ({
  getWatchlist: (...a: unknown[]) => get(...a),
  setOnWatchlist: (...a: unknown[]) => set(...a),
}));

import {
  getWatchlistState, isOnWatchlist, onWatchlistNotice, refreshWatchlist, setWatchlistAccount, toggleWatchlist,
} from "./watchlist-store";

const entry = (id: string) => ({ id, type: "movie" as const, title: id.toUpperCase() });
const shown = () => getWatchlistState().entries.map((e) => e.id);
const notices: string[] = [];
let off: () => void;

beforeEach(async () => {
  vi.useFakeTimers();
  get.mockReset().mockResolvedValue([entry("a"), entry("b")]);
  set.mockReset().mockResolvedValue(undefined);
  notices.length = 0;
  off = onWatchlistNotice((n) => notices.push(`${n.variant}: ${n.message}`));
  setWatchlistAccount("user-1");
});
afterEach(() => {
  off();
  setWatchlistAccount(null);
  vi.useRealTimers();
});

describe("watchlist store", () => {
  it("loads shortly after sign-in, not at once", async () => {
    expect(get).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2000);
    expect(get).toHaveBeenCalledWith("user-1");
    expect(shown()).toEqual(["a", "b"]);
  });

  it("adds and removes only after Plex accepts", async () => {
    await refreshWatchlist();
    let accept!: () => void;
    set.mockReturnValueOnce(new Promise<void>((r) => { accept = r; }));
    const adding = toggleWatchlist(entry("c"));
    expect(isOnWatchlist("c")).toBe(false);
    expect(getWatchlistState().pending.has("c")).toBe(true);
    void toggleWatchlist(entry("c")); // a second click while pending
    accept();
    await adding;
    expect(set).toHaveBeenCalledTimes(1);
    expect(shown()).toEqual(["c", "a", "b"]);
    await toggleWatchlist(entry("a"));
    expect(set).toHaveBeenLastCalledWith("user-1", "a", false);
    expect(shown()).toEqual(["c", "b"]);
    expect(notices).toEqual(["success: Added C to your Watchlist", "success: Removed A from your Watchlist"]);
  });

  it("leaves the list alone and says so when Plex refuses", async () => {
    await refreshWatchlist();
    set.mockRejectedValue(new Error("500"));
    await toggleWatchlist(entry("a"));
    expect(shown()).toEqual(["a", "b"]);
    expect(getWatchlistState().pending.size).toBe(0);
    expect(notices[0]).toMatch(/^error: .*A was not removed/);
  });

  it("does not let a lagging refresh undo a recent change", async () => {
    await refreshWatchlist();
    await toggleWatchlist(entry("a"));
    await toggleWatchlist(entry("c"));
    await refreshWatchlist(); // Plex still answers a, b
    expect(shown()).toEqual(["c", "b"]);
    vi.advanceTimersByTime(121_000);
    await refreshWatchlist();
    expect(shown()).toEqual(["a", "b"]);
  });

  it("ignores the old account's late answers", async () => {
    let answer!: (v: unknown) => void;
    get.mockReturnValueOnce(new Promise((r) => { answer = r; }));
    const first = refreshWatchlist();
    setWatchlistAccount("user-2");
    get.mockResolvedValue([entry("z")]);
    await refreshWatchlist();
    answer([entry("private")]);
    await first;
    expect(shown()).toEqual(["z"]);
    setWatchlistAccount(null);
    expect(shown()).toEqual([]);
  });

  it("reports a failed first load, retries, and keeps the list if a refresh fails", async () => {
    get.mockRejectedValueOnce(new Error("offline"));
    await refreshWatchlist();
    expect(getWatchlistState()).toMatchObject({ status: "error", error: "offline" });
    await vi.advanceTimersByTimeAsync(61_000);
    expect(shown()).toEqual(["a", "b"]);
    get.mockRejectedValueOnce(new Error("offline"));
    await refreshWatchlist();
    expect(getWatchlistState().status).toBe("ready");
    expect(shown()).toEqual(["a", "b"]);
  });
});
