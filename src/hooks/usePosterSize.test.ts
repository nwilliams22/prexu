import { describe, it, expect, vi } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { usePosterSize, homeScale, homePosterWidth, useHomeScale } from "./usePosterSize";

const mockUseBreakpoint = vi.fn();
const mockUsePreferences = vi.fn();

vi.mock("./useBreakpoint", () => ({
  useBreakpoint: () => mockUseBreakpoint(),
}));

vi.mock("./usePreferences", () => ({
  usePreferences: () => mockUsePreferences(),
}));

function setMocks(bp: string, posterSize: string) {
  mockUseBreakpoint.mockReturnValue(bp);
  mockUsePreferences.mockReturnValue({
    preferences: { appearance: { posterSize } },
  });
}

describe("usePosterSize", () => {
  it("returns standard medium size for desktop", () => {
    setMocks("desktop", "medium");
    const { result } = renderHook(() => usePosterSize());

    expect(result.current.posterWidth).toBe(190);
    expect(result.current.posterHeight).toBe(285); // 190 * 1.5
    expect(result.current.preference).toBe("medium");
  });

  it("returns large-breakpoint sizes when bp is large", () => {
    setMocks("large", "medium");
    const { result } = renderHook(() => usePosterSize());

    expect(result.current.posterWidth).toBe(230);
    expect(result.current.posterHeight).toBe(345); // 230 * 1.5
  });

  it("respects small preference", () => {
    setMocks("desktop", "small");
    const { result } = renderHook(() => usePosterSize());

    expect(result.current.posterWidth).toBe(150);
  });

  it("respects large preference on large breakpoint", () => {
    setMocks("large", "large");
    const { result } = renderHook(() => usePosterSize());

    expect(result.current.posterWidth).toBe(280);
  });

  it("uses custom aspect ratio", () => {
    setMocks("desktop", "medium");
    const { result } = renderHook(() => usePosterSize(0.5625));

    expect(result.current.posterWidth).toBe(190);
    expect(result.current.posterHeight).toBe(107); // round(190 * 0.5625)
  });
});

describe("Home scale (BAD-839)", () => {
  it("is 1 at and below 1920x1080", () => {
    expect(homeScale(1280, 800)).toBe(1);
    expect(homeScale(1920, 1080)).toBe(1);
    expect(homeScale(2560, 1000)).toBe(1); // short window: height decides
  });

  it("follows the smaller of the width and height ratios", () => {
    expect(homeScale(3840, 2160)).toBe(2); // 16:9 4K at 100%
    expect(homeScale(3440, 1440)).toBe(1.35); // 21:9 ultrawide: height decides
    expect(homeScale(2560, 1440)).toBe(1.35);
    expect(homeScale(2160, 3840)).toBe(1.15); // portrait: width decides
  });

  it("scales the Poster Size setting from its 1920x1080 width", () => {
    expect(homePosterWidth("medium", 1)).toBe(190);
    expect(homePosterWidth("small", 1)).toBe(150);
    expect(homePosterWidth("medium", 2)).toBe(380);
    expect(homePosterWidth("large", 1.35)).toBe(311);
  });

  it("reads the window once per frame on resize", () => {
    const frames: FrameRequestCallback[] = [];
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((cb) => { frames.push(cb); return frames.length; });
    Object.assign(window, { innerWidth: 1920, innerHeight: 1080 });
    const { result } = renderHook(() => useHomeScale());
    expect(result.current).toBe(1);
    Object.assign(window, { innerWidth: 3440, innerHeight: 1440 });
    act(() => { window.dispatchEvent(new Event("resize")); window.dispatchEvent(new Event("resize")); });
    expect(frames).toHaveLength(1);
    act(() => frames.shift()!(0));
    expect(result.current).toBe(1.35);
    Object.assign(window, { innerWidth: 3441, innerHeight: 1441 });
    act(() => { window.dispatchEvent(new Event("resize")); });
    act(() => frames.shift()!(0));
    expect(result.current).toBe(1.35); // same 0.05 step
    raf.mockRestore();
  });
});
