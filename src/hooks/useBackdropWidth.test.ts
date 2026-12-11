import { describe, it, expect, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { backdropWidthFor, backdropHeightFor } from "../services/plex-library/images";
import { useBackdropWidth, resetBackdropWidthForTests } from "./useBackdropWidth";

describe("backdropWidthFor (BAD-677)", () => {
  it("keeps the old 1920 at 1920x1080 and above", () => {
    expect(backdropWidthFor(1920, 1080, 1)).toBe(1920);
    expect(backdropWidthFor(2560, 1440, 1)).toBe(1920);
    expect(backdropWidthFor(1920, 1080, 2)).toBe(1920);
  });

  it("requests the window width in 320 px steps below that", () => {
    expect(backdropWidthFor(1280, 800, 1)).toBe(1280);
    expect(backdropWidthFor(1300, 800, 1)).toBe(1600);
    expect(backdropWidthFor(1280, 800, 1.25)).toBe(1600);
  });

  it("covers a tall 72vh band in a narrow window", () => {
    // 72 % of 1000 px at 16:9 needs 1280 px of width.
    expect(backdropWidthFor(900, 1000, 1)).toBe(1280);
  });

  it("clamps to 640..1920 and survives bad input", () => {
    expect(backdropWidthFor(300, 200, 1)).toBe(640);
    expect(backdropWidthFor(0, 0, 0)).toBe(1920);
    expect(backdropWidthFor(Number.NaN, 800, 1)).toBe(1920);
  });

  it("gives a 16:9 height", () => {
    expect(backdropHeightFor(1280)).toBe(720);
    expect(backdropHeightFor(1920)).toBe(1080);
  });
});

describe("useBackdropWidth", () => {
  beforeEach(() => resetBackdropWidthForTests());

  function setWindow(w: number, h: number) {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: w });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: h });
    Object.defineProperty(window, "devicePixelRatio", { configurable: true, value: 1 });
  }

  it("grows with the window and never shrinks", async () => {
    setWindow(1280, 800);
    const { result } = renderHook(() => useBackdropWidth());
    expect(result.current).toBe(1280);

    setWindow(1920, 1080);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(result.current).toBe(1920);

    setWindow(1000, 700);
    await act(async () => {
      window.dispatchEvent(new Event("resize"));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
    });
    expect(result.current).toBe(1920);
  });
});
