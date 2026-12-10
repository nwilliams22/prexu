/**
 * Activity notifications from the Plex WebSocket (BAD-722).
 *
 * A running Plex task sends each tick as a pair of updates, one at 100% and
 * one below. The hook used to drop the activity at every 100%, so `isActive`
 * flipped several times a second and the rail ring remounted and restarted
 * its spin each time. It must stay active through those pairs, and still
 * finish on "ended" or when a 100% update is not followed by more progress.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

vi.mock("./useAuth", () => ({
  useAuth: () => ({ server: { uri: "http://qa", accessToken: "t" } }),
}));
vi.mock("../services/plex-activity", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../services/plex-activity")>()),
  getActivities: vi.fn(async () => []),
  getActiveSessions: vi.fn(async () => []),
  getNotificationUrl: () => "ws://qa/notifications",
}));

import { useServerActivityState, ACTIVITY_COMPLETE_GRACE_MS } from "./useServerActivity";

class FakeSocket {
  static last: FakeSocket;
  static OPEN = 1;
  readyState = 1;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  constructor() { FakeSocket.last = this; }
  close() {}
}

const uuid = "butler-1";
function send(event: "started" | "updated" | "ended", progress?: number) {
  const ActivityNotification = {
    event,
    uuid,
    Activity: progress === undefined ? undefined : { uuid, type: "butler", title: "Butler tasks", progress },
  };
  act(() => {
    FakeSocket.last.onmessage?.({ data: JSON.stringify({ NotificationContainer: { type: "activity", ActivityNotification } }) });
  });
}

describe("useServerActivityState activity notifications (BAD-722)", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("WebSocket", FakeSocket);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("stays active through a running task's paired 100% / in-progress updates", () => {
    const { result } = renderHook(() => useServerActivityState());
    send("started", 10);
    expect(result.current.isActive).toBe(true);
    const counterBefore = result.current.completionCounterStore.getSnapshot();
    for (let i = 0; i < 20; i++) {
      send("updated", 100);
      expect(result.current.isActive).toBe(true);
      send("updated", 20 + i);
      expect(result.current.isActive).toBe(true);
      act(() => { vi.advanceTimersByTime(150); });
    }
    expect(result.current.activities[0].progress).toBe(39);
    // No dashboard refresh storm while the task is still running.
    expect(result.current.completionCounterStore.getSnapshot()).toBe(counterBefore);
  });

  it("finishes when a 100% update is not followed by more progress", () => {
    const { result } = renderHook(() => useServerActivityState());
    send("started", 50);
    send("updated", 100);
    act(() => { vi.advanceTimersByTime(ACTIVITY_COMPLETE_GRACE_MS - 1); });
    expect(result.current.isActive).toBe(true);
    const counterBefore = result.current.completionCounterStore.getSnapshot();
    act(() => { vi.advanceTimersByTime(1); });
    expect(result.current.isActive).toBe(false);
    expect(result.current.completionCounterStore.getSnapshot()).toBe(counterBefore + 1);
  });

  it("finishes at once on ended, and the pending 100% timer does not fire later", () => {
    const { result } = renderHook(() => useServerActivityState());
    send("started", 50);
    send("updated", 100);
    const counterBefore = result.current.completionCounterStore.getSnapshot();
    send("ended");
    expect(result.current.isActive).toBe(false);
    act(() => { vi.advanceTimersByTime(ACTIVITY_COMPLETE_GRACE_MS * 2); });
    expect(result.current.completionCounterStore.getSnapshot()).toBe(counterBefore + 1);
  });
});
