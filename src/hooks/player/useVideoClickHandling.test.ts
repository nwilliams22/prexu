import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useVideoClickHandling } from "./useVideoClickHandling";

afterEach(() => vi.useRealTimers());

describe("video click handling", () => {
  it("toggles immediately and never toggles again when the single-click window expires", () => {
    vi.useFakeTimers();
    const togglePlay = vi.fn();
    const toggleFullscreen = vi.fn();
    const { result } = renderHook(() => useVideoClickHandling(togglePlay, toggleFullscreen, vi.fn()));
    act(() => result.current({ detail: 1, timeStamp: 1000 }));
    expect(togglePlay).toHaveBeenCalledTimes(1);
    act(() => vi.advanceTimersByTime(300));
    expect(togglePlay).toHaveBeenCalledTimes(1);
    expect(toggleFullscreen).not.toHaveBeenCalled();
  });

  it.each([true, false])("restores playback before fullscreen when initially playing=%s", (initialPlaying) => {
    vi.useFakeTimers();
    let playing = initialPlaying;
    const togglePlay = vi.fn(() => { playing = !playing; });
    const toggleFullscreen = vi.fn(() => { expect(playing).toBe(initialPlaying); });
    const { result, unmount } = renderHook(() => useVideoClickHandling(togglePlay, toggleFullscreen, vi.fn()));
    act(() => result.current({ detail: 1, timeStamp: 1000 }));
    expect(playing).toBe(!initialPlaying);
    act(() => vi.advanceTimersByTime(100));
    act(() => result.current({ detail: 2, timeStamp: 1100 }));
    expect(toggleFullscreen).toHaveBeenCalledTimes(1);
    expect(playing).toBe(initialPlaying);
    unmount();
    act(() => vi.advanceTimersByTime(300));
    expect(togglePlay).toHaveBeenCalledTimes(2);
  });

  it("still sees a double-click when the second handler runs long after the first (prexu-buxn)", () => {
    vi.useFakeTimers();
    const togglePlay = vi.fn();
    const toggleFullscreen = vi.fn();
    const { result } = renderHook(() => useVideoClickHandling(togglePlay, toggleFullscreen, vi.fn()));
    // Clicks 85 ms apart, but the main thread stalls 400 ms before the second handler runs.
    act(() => result.current({ detail: 1, timeStamp: 5000 }));
    act(() => vi.advanceTimersByTime(400));
    act(() => result.current({ detail: 2, timeStamp: 5085 }));
    expect(toggleFullscreen).toHaveBeenCalledTimes(1);
    expect(togglePlay).toHaveBeenCalledTimes(2);
  });

  it("uses input timestamps when the platform reports no click count", () => {
    const togglePlay = vi.fn();
    const toggleFullscreen = vi.fn();
    const { result } = renderHook(() => useVideoClickHandling(togglePlay, toggleFullscreen, vi.fn()));
    act(() => result.current({ detail: 0, timeStamp: 1000 }));
    act(() => result.current({ detail: 0, timeStamp: 1600 }));
    expect(toggleFullscreen).not.toHaveBeenCalled();
    act(() => result.current({ detail: 0, timeStamp: 1700 }));
    expect(toggleFullscreen).toHaveBeenCalledTimes(1);
    // The pair is consumed: a third quick click is a single click again.
    act(() => result.current({ detail: 0, timeStamp: 1750 }));
    expect(toggleFullscreen).toHaveBeenCalledTimes(1);
    expect(togglePlay).toHaveBeenCalledTimes(4);
  });

  it("treats a triple-click's third click as a single click", () => {
    const togglePlay = vi.fn();
    const toggleFullscreen = vi.fn();
    const { result } = renderHook(() => useVideoClickHandling(togglePlay, toggleFullscreen, vi.fn()));
    act(() => result.current({ detail: 1, timeStamp: 0 }));
    act(() => result.current({ detail: 2, timeStamp: 80 }));
    act(() => result.current({ detail: 3, timeStamp: 160 }));
    expect(toggleFullscreen).toHaveBeenCalledTimes(1);
    expect(togglePlay).toHaveBeenCalledTimes(3);
  });
});
