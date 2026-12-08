import { createChoppinessMonitor, DEFAULT_CHOPPINESS_CONFIG, type FrameSource } from "./choppiness-monitor";

/** Fake clock + fake rAF: frames only run when the test advances them. */
function fakeFrames() {
  let clock = 0;
  let pending: { id: number; cb: (t: number) => void } | null = null;
  let nextId = 1;
  let requests = 0;
  const source: FrameSource = {
    request(cb) {
      requests += 1;
      pending = { id: nextId++, cb };
      return pending.id;
    },
    cancel(id) {
      if (pending?.id === id) pending = null;
    },
  };
  return {
    source,
    now: () => clock,
    advance(ms: number) {
      clock += ms;
    },
    /** Run one frame `ms` after the previous one. Returns false if nothing was scheduled. */
    frame(ms: number) {
      clock += ms;
      const p = pending;
      pending = null;
      if (!p) return false;
      p.cb(clock);
      return true;
    },
    get scheduled() {
      return pending !== null;
    },
    get requests() {
      return requests;
    },
  };
}

/** Scroll for `durationMs`, one frame every `frameMs`, reporting activity each frame. */
function scroll(f: ReturnType<typeof fakeFrames>, m: { notifyActivity(): void }, durationMs: number, frameMs: number) {
  m.notifyActivity();
  for (let t = 0; t < durationMs; t += frameMs) {
    m.notifyActivity();
    f.frame(frameMs);
  }
}

function setup() {
  const f = fakeFrames();
  const onSustainedChoppiness = vi.fn();
  const m = createChoppinessMonitor({ now: f.now, frames: f.source, onSustainedChoppiness });
  // Past the startup grace.
  f.advance(DEFAULT_CHOPPINESS_CONFIG.startupGraceMs + 1);
  return { f, m, onSustainedChoppiness };
}

describe("choppiness monitor", () => {
  it("does not run a permanent rAF loop: nothing is requested without activity, and it stops when idle", () => {
    const { f, m } = setup();
    expect(f.requests).toBe(0);
    m.notifyActivity();
    expect(f.scheduled).toBe(true);
    // Activity ends; frames keep coming only until the idle gap passes.
    for (let i = 0; i < 40 && f.scheduled; i++) f.frame(16);
    expect(f.scheduled).toBe(false);
    expect(m.stats().sampling).toBe(false);
  });

  it("sustained choppiness switches once", () => {
    const { f, m, onSustainedChoppiness } = setup();
    scroll(f, m, 5000, 60); // ~16 fps for 5 s of scrolling
    expect(onSustainedChoppiness).toHaveBeenCalledTimes(1);
    expect(onSustainedChoppiness.mock.calls[0][0]).toMatchObject({ windows: 3, medianFrameMs: 60 });
    // Keeps being choppy: still only once, and sampling has stopped for good.
    scroll(f, m, 5000, 60);
    expect(onSustainedChoppiness).toHaveBeenCalledTimes(1);
    expect(m.stats()).toMatchObject({ triggered: true, sampling: false });
  });

  it("counts choppiness across separate scroll bursts without measuring the idle gap", () => {
    const { f, m, onSustainedChoppiness } = setup();
    for (let burst = 0; burst < 4; burst++) {
      scroll(f, m, 1100, 50);
      while (f.scheduled) f.frame(50); // run out to idle
      f.advance(10_000); // a long pause between scrolls is not a frame
    }
    expect(onSustainedChoppiness).toHaveBeenCalledTimes(1);
  });

  it("a short spike does not switch", () => {
    const { f, m, onSustainedChoppiness } = setup();
    scroll(f, m, 3000, 16); // smooth
    scroll(f, m, 1500, 60); // ~1.5 s of choppiness (another app busy)
    scroll(f, m, 3000, 16); // smooth again
    scroll(f, m, 1500, 60);
    scroll(f, m, 10_000, 16);
    expect(onSustainedChoppiness).not.toHaveBeenCalled();
  });

  it("single long stalls are dropped, not counted", () => {
    const { f, m, onSustainedChoppiness } = setup();
    m.notifyActivity();
    for (let i = 0; i < 600; i++) {
      m.notifyActivity();
      f.frame(i % 10 === 0 ? 400 : 16); // a 400 ms hitch every 10 frames
    }
    expect(onSustainedChoppiness).not.toHaveBeenCalled();
  });

  it("ignores startup: choppiness inside the grace period does not count", () => {
    const f = fakeFrames();
    const onSustainedChoppiness = vi.fn();
    const m = createChoppinessMonitor({ now: f.now, frames: f.source, onSustainedChoppiness });
    scroll(f, m, DEFAULT_CHOPPINESS_CONFIG.startupGraceMs - 100, 60);
    expect(onSustainedChoppiness).not.toHaveBeenCalled();
    expect(m.stats().windowsMeasured).toBe(0);
  });

  it("pause() (window resize) discards the window in progress and the frames during it", () => {
    const { f, m, onSustainedChoppiness } = setup();
    scroll(f, m, 2500, 60);
    m.pause(1000);
    scroll(f, m, 900, 60); // inside the pause: ignored
    scroll(f, m, 2000, 16); // smooth
    scroll(f, m, 2500, 60);
    expect(onSustainedChoppiness).not.toHaveBeenCalled();
  });

  it("dispose stops sampling", () => {
    const { f, m } = setup();
    m.notifyActivity();
    m.dispose();
    expect(f.scheduled).toBe(false);
    m.notifyActivity();
    expect(f.scheduled).toBe(false);
  });
});
