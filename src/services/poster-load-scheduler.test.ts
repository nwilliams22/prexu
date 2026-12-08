import { describe, it, expect } from "vitest";
import { PosterLoadScheduler, createScrollSpeedMeter } from "./poster-load-scheduler";

/** Deterministic clock + timers; `distance` reads a per-element map. */
function harness(options: { maxActive?: number; slotTimeoutMs?: number } = {}) {
  let t = 0;
  const timers = new Map<number, { at: number; fn: () => void }>();
  let nextId = 1;
  const distances = new Map<Element, number>();
  const scheduler = new PosterLoadScheduler({
    maxActive: options.maxActive ?? 2,
    fastScrollPxPerSec: 2000,
    settleMs: 100,
    slotTimeoutMs: options.slotTimeoutMs ?? 15000,
    now: () => t,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { at: t + ms, fn });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id as number);
    },
    distance: (el) => distances.get(el) ?? 0,
  });
  const advance = (ms: number) => {
    const end = t + ms;
    for (;;) {
      const due = [...timers.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) break;
      timers.delete(due[0]);
      t = due[1].at;
      due[1].fn();
    }
    t = end;
  };
  const started: string[] = [];
  const card = (name: string, distance = 0) => {
    const el = document.createElement("div");
    distances.set(el, distance);
    const handle = scheduler.request(el, () => started.push(name));
    return { el, handle, setDistance: (d: number) => distances.set(el, d) };
  };
  return { scheduler, advance, started, card };
}

describe("PosterLoadScheduler", () => {
  it("starts at most maxActive cards and the next one when a slot frees", () => {
    const h = harness();
    const a = h.card("a");
    const b = h.card("b");
    const c = h.card("c");
    a.handle.setNear(true);
    b.handle.setNear(true);
    c.handle.setNear(true);
    expect(h.started).toEqual(["a", "b"]);
    expect(h.scheduler.waitingCount).toBe(1);
    a.handle.release();
    expect(h.started).toEqual(["a", "b", "c"]);
  });

  it("gives a free slot to the card closest to the viewport, oldest first among equals", () => {
    const h = harness({ maxActive: 1 });
    const busy = h.card("busy");
    busy.handle.setNear(true);
    const below = h.card("below", 300);
    const onScreen1 = h.card("on-screen-1", 0);
    const onScreen2 = h.card("on-screen-2", 0);
    below.handle.setNear(true);
    onScreen2.handle.setNear(true);
    onScreen1.handle.setNear(true);
    busy.handle.release();
    expect(h.started).toEqual(["busy", "on-screen-1"]);
    onScreen1.handle.release();
    expect(h.started).toEqual(["busy", "on-screen-1", "on-screen-2"]);
  });

  it("never starts a card that unmounted while waiting", () => {
    const h = harness({ maxActive: 1 });
    const a = h.card("a");
    const b = h.card("b");
    a.handle.setNear(true);
    b.handle.setNear(true);
    b.handle.cancel();
    a.handle.release();
    expect(h.started).toEqual(["a"]);
    expect(h.scheduler.waitingCount).toBe(0);
  });

  it("frees the slot of a card that unmounts while loading", () => {
    const h = harness({ maxActive: 1 });
    const a = h.card("a");
    const b = h.card("b");
    a.handle.setNear(true);
    b.handle.setNear(true);
    a.handle.cancel();
    expect(h.started).toEqual(["a", "b"]);
    expect(h.scheduler.activeCount).toBe(1);
    // A late load event after unmount must not free a second slot.
    a.handle.release();
    expect(h.scheduler.activeCount).toBe(1);
  });

  it("skips a card that left the near-viewport margin before its turn", () => {
    const h = harness({ maxActive: 1 });
    const a = h.card("a");
    const b = h.card("b");
    const c = h.card("c");
    a.handle.setNear(true);
    b.handle.setNear(true);
    c.handle.setNear(true);
    b.handle.setNear(false);
    a.handle.release();
    expect(h.started).toEqual(["a", "c"]);
  });

  it("holds every start during a fast scroll and starts on-screen cards once it settles", () => {
    const h = harness({ maxActive: 2 });
    h.scheduler.noteScroll(15000);
    const passed = h.card("passed", 0);
    passed.handle.setNear(true);
    h.advance(50);
    h.scheduler.noteScroll(15000);
    // Scrolled past before the scroll settled: it unmounts unstarted.
    passed.handle.cancel();
    const landed1 = h.card("landed-1", 0);
    const landed2 = h.card("landed-2", 0);
    const margin = h.card("margin", 150);
    margin.handle.setNear(true);
    landed2.handle.setNear(true);
    landed1.handle.setNear(true);
    h.advance(99);
    expect(h.started).toEqual([]);
    h.advance(1);
    expect(h.started).toEqual(["landed-1", "landed-2"]);
  });

  it("does not hold starts for a normal-speed scroll", () => {
    const h = harness();
    h.scheduler.noteScroll(1200);
    const a = h.card("a");
    a.handle.setNear(true);
    expect(h.started).toEqual(["a"]);
  });

  it("reclaims a slot whose image never reports load or error", () => {
    const h = harness({ maxActive: 1, slotTimeoutMs: 1000 });
    const a = h.card("a");
    const b = h.card("b");
    a.handle.setNear(true);
    b.handle.setNear(true);
    expect(h.started).toEqual(["a"]);
    h.advance(1000);
    expect(h.started).toEqual(["a", "b"]);
  });
});

describe("createScrollSpeedMeter", () => {
  it("reports px/s between events from the same scroller", () => {
    let t = 0;
    const speed = createScrollSpeedMeter(() => t);
    const main = {};
    expect(speed(main, 0, 0)).toBe(0);
    t = 16;
    expect(speed(main, 240, 0)).toBe(15000);
    t = 32;
    expect(speed(main, 260, 0)).toBe(1250);
  });

  it("counts an A-Z jump after a pause as fast and a wheel notch as slow", () => {
    let t = 0;
    const speed = createScrollSpeedMeter(() => t);
    const main = {};
    expect(speed(main, 0, 0)).toBe(0);
    t = 1000;
    expect(speed(main, 5000, 0)).toBe(20000);
    t = 2000;
    expect(speed(main, 5040, 0)).toBe(160);
  });
});
