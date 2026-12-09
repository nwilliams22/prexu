import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, renderHook } from "@testing-library/react";

vi.mock("../../services/logger", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() },
}));

import { useStarvationFallback, type FallbackSource } from "./useStarvationFallback";
import { PLAYER_GEOMETRY_EVENT } from "../../services/player";
import type { FrameSample } from "./starvationPolicy";

let clock = 0;
let emit: ((s: FrameSample) => void) | null = null;
const subscribe = (fn: (s: FrameSample) => void) => {
  emit = fn;
  return () => { emit = null; };
};

/** Advance `seconds` at 1 Hz, `dropped` of 24 frames each second. */
function tick(seconds: number, dropped: number) {
  for (let i = 0; i < seconds; i++) {
    clock += 1000;
    act(() => emit?.({ atMs: clock, dropped, expected: 24, intervalMs: 1000 }));
  }
}

const direct4k: FallbackSource = { loadId: 1, sourceKind: "direct", sourceHeightPx: 2160 };

function setup(over: Partial<Parameters<typeof useStarvationFallback>[0]> = {}) {
  const onSwitch = vi.fn();
  const hook = renderHook((props: Parameters<typeof useStarvationFallback>[0]) => useStarvationFallback(props), {
    initialProps: {
      ratingKey: "1",
      source: direct4k,
      isPlaying: true,
      autoSwitch: false,
      subscribe,
      onSwitch,
      now: () => clock,
      ...over,
    },
  });
  return { ...hook, onSwitch };
}

beforeEach(() => {
  clock = 0;
  emit = null;
});

describe("useStarvationFallback", () => {
  it("offers the next lower preset after sustained drops, and accept switches", () => {
    const { result, onSwitch } = setup();
    tick(20, 6);
    expect(result.current.offer?.preset).toBe("1080p");
    act(() => result.current.accept());
    expect(onSwitch).toHaveBeenCalledWith("1080p");
    expect(result.current.offer).toBeNull();
  });

  // BAD-719: 12 + 1 dropped frames while the pop-out window is dragged larger.
  function resizeBurst(fire: () => void) {
    const { result } = setup();
    tick(15, 0);
    act(fire);
    tick(1, 12);
    act(fire);
    tick(1, 1);
    tick(10, 0);
    return result.current.offer;
  }

  it("a window resize burst does not offer lower quality", () => {
    expect(resizeBurst(() => { window.dispatchEvent(new Event("resize")); })).toBeNull();
  });

  it("a pop-out or mini player change does not offer lower quality", () => {
    expect(resizeBurst(() => { window.dispatchEvent(new Event(PLAYER_GEOMETRY_EVENT)); })).toBeNull();
  });

  it("the same burst with no resize does offer (control)", () => {
    expect(resizeBurst(() => {})?.preset).toBe("1080p");
  });

  it("does not offer for clean playback", () => {
    const { result } = setup();
    tick(30, 0);
    expect(result.current.offer).toBeNull();
  });

  it("does not offer while paused", () => {
    const { result } = setup({ isPlaying: false });
    tick(30, 12);
    expect(result.current.offer).toBeNull();
  });

  it("does not offer at the lowest transcode preset", () => {
    const { result, onSwitch } = setup({
      source: { loadId: 1, sourceKind: "transcode", transcodeQuality: "480p", sourceHeightPx: 2160 },
      autoSwitch: true,
    });
    tick(30, 12);
    expect(result.current.offer).toBeNull();
    expect(onSwitch).not.toHaveBeenCalled();
  });

  it("a seek restarts the window", () => {
    const { result } = setup();
    tick(11, 6); // one sample short of triggering
    act(() => result.current.noteSeek());
    tick(3, 6); // settle grace
    expect(result.current.offer).toBeNull();
    tick(8, 6);
    expect(result.current.offer).not.toBeNull();
  });

  it("remembers a dismiss for the rest of the item, and forgets it for the next item", () => {
    const { result, rerender, onSwitch } = setup();
    tick(20, 6);
    act(() => result.current.dismiss());
    tick(30, 6);
    expect(result.current.offer).toBeNull();
    rerender({
      ratingKey: "2", source: { ...direct4k, loadId: 2 }, isPlaying: true,
      autoSwitch: false, subscribe, onSwitch, now: () => clock,
    });
    tick(20, 6);
    expect(result.current.offer?.preset).toBe("1080p");
  });

  it("switches without asking when autoSwitch is on", () => {
    const { result, onSwitch } = setup({ autoSwitch: true });
    tick(20, 6);
    expect(onSwitch).toHaveBeenCalledTimes(1);
    expect(onSwitch).toHaveBeenCalledWith("1080p");
    expect(result.current.offer).toBeNull();
    tick(20, 6); // no repeat until a new load arrives
    expect(onSwitch).toHaveBeenCalledTimes(1);
  });
});
