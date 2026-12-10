import { describe, it, expect } from "vitest";
import {
  createStarvationDetector,
  frameSampleFromPerf,
  nextLowerPreset,
  sourceHeight,
  STARVATION_POLICY,
} from "./starvationPolicy";

/** Feed `seconds` 1 Hz samples at 24 fps with `dropped` drops each, starting at `fromMs`. */
function run(
  d: ReturnType<typeof createStarvationDetector>,
  fromMs: number,
  seconds: number,
  dropped: number,
): Array<number | null> {
  const out: Array<number | null> = [];
  for (let i = 1; i <= seconds; i++) {
    out.push(d.feed({ atMs: fromMs + i * 1000, dropped, expected: 24, intervalMs: 1000 }));
  }
  return out;
}

describe("createStarvationDetector", () => {
  it("does nothing before a source starts", () => {
    const d = createStarvationDetector();
    expect(run(d, 0, 20, 24).every((r) => r === null)).toBe(true);
  });

  it("triggers on sustained drops above 5% once the window is covered", () => {
    const d = createStarvationDetector();
    d.noteStart(0);
    // 5 s grace, then 8 s needed before the window can trigger.
    const out = run(d, 0, 20, 6); // 25% drops
    const first = out.findIndex((r) => r !== null);
    // Samples at t=5s onward count; t=5..12 is 8 samples → index 11 (t=12s).
    expect(first).toBe(11);
    expect(out[first]).toBeCloseTo(0.25);
  });

  it("does not trigger at or below the threshold", () => {
    const d = createStarvationDetector();
    d.noteStart(0);
    // 1 drop in 24 ≈ 4.2%
    expect(run(d, 0, 30, 1).every((r) => r === null)).toBe(true);
  });

  it("ignores a burst that is diluted across the 10 s window", () => {
    const d = createStarvationDetector();
    d.noteStart(0);
    run(d, 0, 15, 0);
    // one bad second (10 of 24 dropped) in an otherwise clean window: 10/240 ≈ 4.2%
    expect(d.feed({ atMs: 16_000, dropped: 10, expected: 24, intervalMs: 1000 })).toBeNull();
  });

  it("ignores the start grace even for heavy drops", () => {
    const d = createStarvationDetector();
    d.noteStart(0);
    expect(run(d, 0, 4, 24).every((r) => r === null)).toBe(true);
    expect(d.ratio()).toBeNull();
  });

  it("a seek or resume resets the window and adds a settle grace", () => {
    const d = createStarvationDetector();
    d.noteStart(0);
    run(d, 0, 10, 6); // t=1..10 s, not yet covered enough to trigger? 6 samples (5..10)
    d.noteSettle(10_000);
    const out = run(d, 10_000, 12, 6); // t=11..22
    // settle grace until 13 s; samples from 13 s, need 8 → first at 20 s (index 9)
    expect(out.findIndex((r) => r !== null)).toBe(9);
  });

  // BAD-719: the owner's pop-out resize — 12 then 1 dropped frames in the
  // two samples around a one-second resize of an otherwise clean 4K play.
  function ownerResizeBurst(d: ReturnType<typeof createStarvationDetector>, resize: boolean) {
    d.noteStart(0);
    const clean = run(d, 0, 15, 0); // t=1..15 s
    if (resize) {
      for (let t = 15_000; t <= 16_100; t += 100) d.noteDisturbance(t);
    }
    return [
      ...clean,
      d.feed({ atMs: 16_000, dropped: 12, expected: 24, intervalMs: 1000 }),
      d.feed({ atMs: 17_000, dropped: 1, expected: 24, intervalMs: 1000 }),
      ...run(d, 17_000, 10, 0),
    ];
  }

  it("the owner's resize burst crosses 5% when nothing marks it", () => {
    const out = ownerResizeBurst(createStarvationDetector(), false);
    expect(out.find((r) => r !== null)).toBeCloseTo(13 / 240);
  });

  it("a resize burst does not raise the offer", () => {
    const out = ownerResizeBurst(createStarvationDetector(), true);
    expect(out.every((r) => r === null)).toBe(true);
  });

  it("a disturbance does not reset the window", () => {
    const d = createStarvationDetector();
    d.noteStart(0);
    run(d, 0, 12, 6); // t=5..12 counted: 8 s at 25 %
    d.noteDisturbance(12_200);
    // t=13 and t=14 overlap the grace (until 13.7 s) and are skipped; t=15
    // counts and the window still holds the earlier drops.
    expect(d.feed({ atMs: 13_000, dropped: 6, expected: 24, intervalMs: 1000 })).toBeNull();
    expect(d.feed({ atMs: 14_000, dropped: 6, expected: 24, intervalMs: 1000 })).toBeNull();
    expect(d.feed({ atMs: 15_000, dropped: 6, expected: 24, intervalMs: 1000 })).toBeCloseTo(0.25);
  });

  it("steady drops with no resize still raise the offer", () => {
    const d = createStarvationDetector();
    d.noteStart(0);
    const out = run(d, 0, 30, 2); // 8.3 %
    expect(out.some((r) => r !== null)).toBe(true);
  });

  it("repeated small resizes cannot hide steady drops for good", () => {
    const d = createStarvationDetector();
    d.noteStart(0);
    let fired: number | null = null;
    // A resize every 1.5 s, forever, while 25 % of frames drop.
    for (let i = 1; i <= 60 && fired === null; i++) {
      const t = i * 1000;
      if (t % 1500 === 0 || (t - 500) % 1500 === 0) d.noteDisturbance(t - 200);
      fired = d.feed({ atMs: t, dropped: 6, expected: 24, intervalMs: 1000 });
    }
    expect(fired).not.toBeNull();
  });

  it("skips samples with no expected frames", () => {
    const d = createStarvationDetector();
    d.noteStart(0);
    expect(d.feed({ atMs: 9_000, dropped: 5, expected: 0, intervalMs: 1000 })).toBeNull();
    expect(d.ratio()).toBeNull();
  });

  it("exposes the documented proposal numbers", () => {
    expect(STARVATION_POLICY).toMatchObject({
      dropRatio: 0.05,
      windowMs: 10_000,
      startGraceMs: 5_000,
      settleGraceMs: 3_000,
      disturbanceGraceMs: 1_500,
      disturbanceBudgetMs: 10_000,
      disturbanceBudgetWindowMs: 30_000,
    });
  });
});

describe("nextLowerPreset", () => {
  it("offers 1080p for 4K direct play", () => {
    expect(nextLowerPreset({ sourceKind: "direct", sourceHeightPx: 2160 })).toBe("1080p");
  });
  it("offers 720p for 1080p direct play and local files", () => {
    expect(nextLowerPreset({ sourceKind: "direct", sourceHeightPx: 1080 })).toBe("720p");
    expect(nextLowerPreset({ sourceKind: "local", sourceHeightPx: 1080 })).toBe("720p");
  });
  it("offers the lowest preset for an SD source", () => {
    expect(nextLowerPreset({ sourceKind: "direct", sourceHeightPx: 480 })).toBe("480p");
  });
  it("steps one rung down a transcode and stops at the bottom", () => {
    expect(nextLowerPreset({ sourceKind: "transcode", transcodeQuality: "1080p", sourceHeightPx: 2160 })).toBe("720p");
    expect(nextLowerPreset({ sourceKind: "transcode", transcodeQuality: "720p", sourceHeightPx: 2160 })).toBe("480p");
    expect(nextLowerPreset({ sourceKind: "transcode", transcodeQuality: "480p", sourceHeightPx: 2160 })).toBeNull();
  });
  it("starts at the top rung for an original-quality transcode", () => {
    expect(nextLowerPreset({ sourceKind: "transcode", transcodeQuality: "original", sourceHeightPx: 2160 })).toBe("1080p");
  });
});

describe("sourceHeight", () => {
  it("maps Plex videoResolution labels", () => {
    expect(sourceHeight("4k")).toBe(2160);
    expect(sourceHeight("1080")).toBe(1080);
    expect(sourceHeight("sd")).toBe(480);
    expect(sourceHeight(undefined)).toBeNull();
    expect(sourceHeight("1080", 1036)).toBe(1036);
  });
});

describe("frameSampleFromPerf", () => {
  it("converts fps × interval into expected frames", () => {
    expect(frameSampleFromPerf({ droppedDelta: 3, intervalMs: 2000, estimatedVfFps: 24 }, 50)).toEqual({
      atMs: 50, dropped: 3, expected: 48, intervalMs: 2000,
    });
  });
  it("returns null without an fps estimate", () => {
    expect(frameSampleFromPerf({ droppedDelta: 3, intervalMs: 1000, estimatedVfFps: null }, 0)).toBeNull();
  });
});
