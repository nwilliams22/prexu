import { describe, it, expect, vi, beforeEach } from "vitest";
import { StrictMode, createElement, type ReactNode } from "react";
import { renderHook, act, waitFor } from "@testing-library/react";
import { playNotificationSound } from "../utils/notificationSound";
import { parseInvite } from "../services/watch-sync";
import { useInvites, useInviteState } from "./useInvites";

// ── Mocks ──

// Capture the event handlers useInviteState registers so tests can drive
// state changes by invoking them directly (mirrors the watch-sync event bus).
const registeredHandlers: Record<string, (data?: unknown) => void> = {};
const mockWatchSyncOn = vi.fn((event: string, cb: (data?: unknown) => void) => {
  registeredHandlers[event] = cb;
  return vi.fn(); // unsubscribe
});
const mockWatchSyncConnect = vi.fn();
const mockWatchSyncDisconnect = vi.fn();
vi.mock("../services/watch-sync", async (original) => ({
  parseInvite: (await original<typeof import("../services/watch-sync")>()).parseInvite,
  watchSync: {
    on: (...args: [string, (data?: unknown) => void]) => mockWatchSyncOn(...args),
    connect: (...args: unknown[]) => mockWatchSyncConnect(...args),
    disconnect: (...args: unknown[]) => mockWatchSyncDisconnect(...args),
  },
}));

vi.mock("../services/plex-api", () => ({
  getPlexUser: vi.fn(() =>
    Promise.resolve({ username: "tester", thumb: "thumb.jpg" }),
  ),
}));

vi.mock("../services/storage", () => ({
  getRelayUrl: vi.fn(() => Promise.resolve("wss://relay.test/ws")),
  relayTokenFor: vi.fn((_url: string, token: string) => Promise.resolve(token === "token" ? "server-token" : token)),
}));

const mockRefreshSuggestion = vi.fn(() => Promise.resolve(true));
vi.mock("../services/relay-suggestion", () => ({
  refreshRelaySuggestion: (...args: unknown[]) => mockRefreshSuggestion(...(args as [])),
}));
vi.mock("../services/tmdb", () => ({ resetTmdbRelayCache: vi.fn() }));

vi.mock("../utils/notificationSound", () => ({
  playNotificationSound: vi.fn(),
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

describe("useInvites (context hook)", () => {
  it("throws when used outside provider", () => {
    expect(() => {
      renderHook(() => useInvites());
    }).toThrow("useInvites must be used within InviteProvider");
  });
});

// Regression for prexu-9f4s.1: the context value must keep a stable identity
// across re-renders that don't change its state, so AppProviders' unrelated
// high-frequency re-renders don't re-render every Invite consumer.
describe("useInviteState — context value identity (prexu-9f4s.1)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    for (const key of Object.keys(registeredHandlers)) {
      delete registeredHandlers[key];
    }
    // vi.clearAllMocks() clears call history but NOT the implementation, so
    // re-prime the handler-capturing impl for each test.
    mockWatchSyncOn.mockImplementation(
      (event: string, cb: (data?: unknown) => void) => {
        registeredHandlers[event] = cb;
        return vi.fn();
      },
    );
  });

  it("returns a stable object across a re-render that doesn't change its state", () => {
    const { result, rerender } = renderHook(() =>
      useInviteState("token", null),
    );
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
  });

  it("returns a new object when its own state changes (relay connects)", () => {
    const { result } = renderHook(() => useInviteState("token", null));
    const before = result.current;
    act(() => {
      registeredHandlers["connected"]?.();
    });
    expect(result.current.isRelayConnected).toBe(true);
    expect(result.current).not.toBe(before);
  });
});

it("revokes only the matching pending invite", () => {
  const { result } = renderHook(() => useInviteState(null));
  const raw = { type: "invite_received" as const, session_id: "one", media_title: "QA", media_rating_key: "2", media_type: "movie", sender_username: "host", sender_thumb: "", sent_at: Date.now(), relay_url: "ws://relay.test" };
  act(() => {
    registeredHandlers.invite_received(raw);
    registeredHandlers.invite_received({ ...raw, session_id: "two" });
  });
  expect(result.current.invites).toHaveLength(2);
  act(() => registeredHandlers.invite_revoked({ session_id: "one" }));
  expect(result.current.invites).toEqual([parseInvite({ ...raw, session_id: "two" })]);
});


it("removes every invite at its ten-minute deadline without a mounted popup", () => {
  vi.useFakeTimers();
  try {
    const { result, unmount } = renderHook(() => useInviteState(null));
    const raw = { type: "invite_received", session_id: "one", media_title: "QA", media_rating_key: "17", media_type: "movie", sender_username: "host", sender_thumb: "", sent_at: Date.now(), relay_url: "" };
    act(() => registeredHandlers.invite_received(raw));
    act(() => vi.advanceTimersByTime(599_000));
    expect(result.current.invites).toHaveLength(1);
    act(() => vi.advanceTimersByTime(1000));
    expect(result.current.invites).toHaveLength(0);
    act(() => registeredHandlers.pending_invites({ invites: [raw] }));
    expect(result.current.invites).toHaveLength(0);
    unmount();
  } finally { vi.useRealTimers(); }
});

// Regression for prexu-31ql: one incoming invite plays exactly one sound.
describe("useInviteState — invite notification sound (prexu-31ql)", () => {
  const wire = (sessionId: string) => ({
    type: "invite_received" as const,
    session_id: sessionId,
    media_title: "Prexu QA Pattern",
    media_rating_key: "2",
    media_type: "movie",
    sender_username: "qa-guest",
    sender_thumb: "",
    sent_at: Date.now(),
    relay_url: "ws://relay.test",
  });
  const strict = ({ children }: { children: ReactNode }) =>
    createElement(StrictMode, null, children);

  beforeEach(() => {
    vi.mocked(playNotificationSound).mockClear();
  });

  it("plays the sound exactly once for one invite, even under StrictMode", () => {
    const { result } = renderHook(() => useInviteState("token", null), { wrapper: strict });
    act(() => registeredHandlers.invite_received(wire("s1")));
    expect(result.current.invites).toHaveLength(1);
    expect(playNotificationSound).toHaveBeenCalledTimes(1);
  });

  it("does not play again when the same session is delivered again", () => {
    const { result } = renderHook(() => useInviteState("token", null));
    act(() => registeredHandlers.invite_received(wire("s1")));
    act(() => registeredHandlers.invite_received(wire("s1")));
    act(() => registeredHandlers.pending_invites({ invites: [wire("s1")] }));
    expect(result.current.invites).toHaveLength(1);
    expect(playNotificationSound).toHaveBeenCalledTimes(1);
  });

  it("plays once for one batch of pending invites", () => {
    const { result } = renderHook(() => useInviteState("token", null));
    act(() => registeredHandlers.pending_invites({ invites: [wire("s1"), wire("s2")] }));
    expect(result.current.invites).toHaveLength(2);
    expect(playNotificationSound).toHaveBeenCalledTimes(1);
  });

  it("plays nothing when an invite is revoked, and again for a later invite", () => {
    const { result } = renderHook(() => useInviteState("token", null));
    act(() => registeredHandlers.invite_received(wire("s1")));
    act(() => registeredHandlers.invite_revoked({ session_id: "s1" }));
    expect(result.current.invites).toHaveLength(0);
    expect(playNotificationSound).toHaveBeenCalledTimes(1);
    act(() => registeredHandlers.invite_received(wire("s1")));
    expect(playNotificationSound).toHaveBeenCalledTimes(2);
  });
});

it("refreshes the server's relay suggestion, tells the user once, and connects with the relay's token", async () => {
  const server = { name: "bd-server", clientIdentifier: "m", accessToken: "server-token", uri: "https://plex.test" };
  const notice = vi.fn();
  renderHook(() => useInviteState("token", server, notice));
  await waitFor(() => expect(mockWatchSyncConnect).toHaveBeenCalled());
  expect(mockRefreshSuggestion).toHaveBeenCalledWith(server);
  expect(notice).toHaveBeenCalledWith("bd-server");
  // relayTokenFor picked the server token for this relay; the account token was not sent.
  expect(mockWatchSyncConnect).toHaveBeenLastCalledWith("wss://relay.test/ws", "server-token", "tester", "thumb.jpg");
});
