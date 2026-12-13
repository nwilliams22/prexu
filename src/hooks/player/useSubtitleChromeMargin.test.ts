import { describe, expect, it } from "vitest";
import {
  chromeHeightToSubMargin,
  SUB_MARGIN_Y_DEFAULT,
  SUB_MARGIN_Y_GAP,
} from "./useSubtitleChromeMargin";

describe("chromeHeightToSubMargin", () => {
  it("scales the bar height to mpv's 720-tall OSD and adds the gap", () => {
    // 120 css px of an 800 px window = 108 scaled px
    expect(chromeHeightToSubMargin(120, 800)).toBe(108 + SUB_MARGIN_Y_GAP);
    expect(chromeHeightToSubMargin(100, 720)).toBe(100 + SUB_MARGIN_Y_GAP);
  });

  it("never goes below mpv's default", () => {
    expect(chromeHeightToSubMargin(1, 2000)).toBe(SUB_MARGIN_Y_DEFAULT);
  });

  it("falls back to the default for unusable measurements", () => {
    expect(chromeHeightToSubMargin(0, 800)).toBe(SUB_MARGIN_Y_DEFAULT);
    expect(chromeHeightToSubMargin(120, 0)).toBe(SUB_MARGIN_Y_DEFAULT);
    expect(chromeHeightToSubMargin(Number.NaN, 800)).toBe(SUB_MARGIN_Y_DEFAULT);
  });
});
