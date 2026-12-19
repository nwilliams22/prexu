import { renderHook, act } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { useHtml5WakeLock } from "./useHtml5WakeLock";
const mocks = vi.hoisted(() => ({ invoke: vi.fn().mockResolvedValue(undefined), isTauri: vi.fn(() => true) }));
vi.mock("@tauri-apps/api/core", () => mocks);
vi.mock("../../services/logger", () => ({ logger: { debug: vi.fn() } }));
beforeEach(() => { mocks.invoke.mockClear(); mocks.isTauri.mockReturnValue(true); });
const flush = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
it("holds only after playing, deduplicates seek/buffer events, releases on every terminal event", async () => {
  const current = document.createElement("video");
  const ref = { current };
  const { unmount } = renderHook(() => useHtml5WakeLock(ref, "movie", false));
  current.dispatchEvent(new Event("play"));
  await flush();
  expect(mocks.invoke).not.toHaveBeenCalled();
  for (const terminal of ["pause", "ended", "error", "emptied"]) {
    mocks.invoke.mockClear();
    for (const event of ["playing", "seeking", "waiting", "playing"]) current.dispatchEvent(new Event(event));
    current.dispatchEvent(new Event(terminal));
    await flush();
    expect(mocks.invoke.mock.calls).toEqual([["playback_set_awake", { active: true }], ["playback_set_awake", { active: false }]]);
  }
  mocks.invoke.mockClear();
  current.dispatchEvent(new Event("playing"));
  unmount();
  await flush();
  expect(mocks.invoke.mock.calls).toEqual([["playback_set_awake", { active: true }], ["playback_set_awake", { active: false }]]);
});
it("releases for fatal HLS error and source replacement", async () => {
  const ref = { current: document.createElement("video") };
  const { rerender, unmount } = renderHook(({ source, failed }) => useHtml5WakeLock(ref, source, failed), { initialProps: { source: "a", failed: false } });
  ref.current.dispatchEvent(new Event("playing"));
  rerender({ source: "b", failed: false });
  ref.current.dispatchEvent(new Event("playing"));
  rerender({ source: "b", failed: true });
  await flush();
  expect(mocks.invoke.mock.calls.map(call => call[1].active)).toEqual([true, false, true, false, false]);
  unmount();
});
it("does not invoke desktop commands in a browser", async () => {
  mocks.isTauri.mockReturnValue(false);
  const ref = { current: document.createElement("video") };
  const { unmount } = renderHook(() => useHtml5WakeLock(ref, "a", false));
  ref.current.dispatchEvent(new Event("playing")); unmount(); await flush();
  expect(mocks.invoke).not.toHaveBeenCalled();
});
it("orders teardown after an acquire whose IPC response is delayed", async () => {
  let resolveAcquire!: () => void;
  mocks.invoke.mockImplementationOnce(() => new Promise<void>(resolve => { resolveAcquire = resolve; }));
  const ref = { current: document.createElement("video") };
  const { unmount } = renderHook(() => useHtml5WakeLock(ref, "a", false));
  ref.current.dispatchEvent(new Event("playing"));
  await flush();
  unmount();
  await flush();
  expect(mocks.invoke.mock.calls).toEqual([["playback_set_awake", { active: true }]]);
  resolveAcquire();
  await flush();
  expect(mocks.invoke.mock.calls).toEqual([["playback_set_awake", { active: true }], ["playback_set_awake", { active: false }]]);
});
it("continues forwarding releases after an IPC rejection", async () => {
  mocks.invoke.mockRejectedValueOnce(new Error("worker unavailable"));
  const ref = { current: document.createElement("video") };
  const { unmount } = renderHook(() => useHtml5WakeLock(ref, "a", false));
  ref.current.dispatchEvent(new Event("playing"));
  ref.current.dispatchEvent(new Event("pause"));
  await flush();
  expect(mocks.invoke.mock.calls).toEqual([["playback_set_awake", { active: true }], ["playback_set_awake", { active: false }]]);
  unmount();
});
