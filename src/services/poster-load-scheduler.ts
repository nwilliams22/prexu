/**
 * Poster load scheduler (BAD-707).
 *
 * Before this, every PosterCard set its <img> src the moment it came within
 * 200 px of the viewport. During a fast scroll that is every card the grid
 * mounts on the way past, and none of those requests are cancelled when the
 * card unmounts again: they sit in WebKit's per-host connection queue ahead of
 * the cards the user stopped on. On a 3,576-movie library the server log
 * showed ~1,700 poster requests completing in strict alphabetical order for
 * ~20 s after the scroll ended.
 *
 * Cards now ask this scheduler for a slot instead:
 *  - At most `maxActive` cards load at once (twice WebKit's connection limit). The rest wait here, where a card
 *    that unmounts simply leaves the queue: no request was ever made for it.
 *  - While any scroller moves faster than `fastScrollPxPerSec`, no card
 *    starts; cards that only flash past never request anything. That speed is
 *    about what six connections at ~120 ms per poster can fill (~50 cards/s,
 *    six or seven rows of a desktop grid), so slower scrolling, including
 *    ordinary wheel scrolling, starts cards exactly as before. Starting is
 *    allowed again `settleMs` after the last fast scroll event.
 *  - A free slot goes to the waiting card closest to the viewport (on screen
 *    first), oldest first among equals.
 *  - A card that unmounts while loading gives its slot back immediately (the
 *    hook also clears the <img> src, which lets WebKit drop the request).
 */

import { logger } from "./logger";

export interface PosterLoadHandle {
  /** The card entered (true) or left (false) the near-viewport margin. */
  setNear(near: boolean): void;
  /** The card's image finished (loaded or failed): free its slot. */
  release(): void;
  /** The card unmounted: leave the queue, or free the slot if loading. */
  cancel(): void;
}

export interface PosterLoadSchedulerOptions {
  /**
   * Cards loading at once (default 12). WebKit opens 6 HTTP/1.1 connections
   * per host; granting twice that keeps the next-best six queued inside
   * WebKit, so a freed connection is reused at once instead of after a React
   * render. Measured on the QA grid: a cap of 6 left posters blank longer
   * during normal-speed scrolling; 12 matched the old behaviour.
   */
  maxActive?: number;
  /** Scroll speed above which no card starts (px/s). */
  fastScrollPxPerSec?: number;
  /** Quiet time after the last fast scroll event before cards start (ms). */
  settleMs?: number;
  /** A granted slot is reclaimed after this long even with no load/error event (ms). */
  slotTimeoutMs?: number;
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
  /** Pixels between an element and the viewport (0 = on screen). */
  distance?: (el: Element) => number;
}

type State = "waiting" | "active" | "finished";

interface Entry {
  el: Element;
  start: () => void;
  near: boolean;
  seq: number;
  state: State;
  timeout: unknown;
}

export const DEFAULT_MAX_ACTIVE = 12;
export const DEFAULT_FAST_SCROLL_PX_PER_SEC = 2000;
export const DEFAULT_SETTLE_MS = 100;
const DEFAULT_SLOT_TIMEOUT_MS = 15000;

export function viewportDistance(el: Element): number {
  const rect = el.getBoundingClientRect();
  const h = typeof window === "undefined" ? 0 : window.innerHeight;
  const w = typeof window === "undefined" ? 0 : window.innerWidth;
  const dy = rect.bottom < 0 ? -rect.bottom : rect.top > h ? rect.top - h : 0;
  const dx = rect.right < 0 ? -rect.right : rect.left > w ? rect.left - w : 0;
  return dy + dx;
}

export class PosterLoadScheduler {
  private readonly maxActive: number;
  private readonly fastScrollPxPerSec: number;
  private readonly settleMs: number;
  private readonly slotTimeoutMs: number;
  private readonly now: () => number;
  private readonly setTimer: (fn: () => void, ms: number) => unknown;
  private readonly clearTimer: (id: unknown) => void;
  private readonly distance: (el: Element) => number;
  private readonly waiting = new Set<Entry>();
  private active = 0;
  private seq = 0;
  /** No card starts before this time (a fast scroll is in progress). */
  private fastUntil = Number.NEGATIVE_INFINITY;
  private pumpTimer: unknown = null;
  private pumpAt = Number.POSITIVE_INFINITY;

  constructor(options: PosterLoadSchedulerOptions = {}) {
    this.maxActive = options.maxActive ?? DEFAULT_MAX_ACTIVE;
    this.fastScrollPxPerSec = options.fastScrollPxPerSec ?? DEFAULT_FAST_SCROLL_PX_PER_SEC;
    this.settleMs = options.settleMs ?? DEFAULT_SETTLE_MS;
    this.slotTimeoutMs = options.slotTimeoutMs ?? DEFAULT_SLOT_TIMEOUT_MS;
    this.now = options.now ?? (() => performance.now());
    this.setTimer = options.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimer = options.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
    this.distance = options.distance ?? viewportDistance;
  }

  /** A scroller moved at `pxPerSec`. A fast scroll holds every start until it settles. */
  noteScroll(pxPerSec: number): void {
    if (pxPerSec <= this.fastScrollPxPerSec) return;
    const wasFast = this.isFast();
    this.fastUntil = this.now() + this.settleMs;
    if (!wasFast) logger.trace("library", "poster loads held for fast scroll", { pxPerSec: Math.round(pxPerSec) });
    this.schedulePump(this.fastUntil);
  }

  isFast(): boolean {
    return this.now() < this.fastUntil;
  }

  /** Register a card. `start` is called once, when it is granted a slot. */
  request(el: Element, start: () => void): PosterLoadHandle {
    const entry: Entry = {
      el,
      start,
      near: false,
      seq: this.seq++,
      state: "waiting",
      timeout: null,
    };
    this.waiting.add(entry);
    return {
      setNear: (near) => {
        if (entry.state !== "waiting" || entry.near === near) return;
        entry.near = near;
        if (near) this.pump();
      },
      release: () => this.finish(entry),
      cancel: () => this.finish(entry),
    };
  }

  get activeCount(): number {
    return this.active;
  }

  get waitingCount(): number {
    return this.waiting.size;
  }

  private finish(entry: Entry): void {
    if (entry.state === "finished") return;
    if (entry.state === "active") {
      this.active--;
      if (entry.timeout !== null) this.clearTimer(entry.timeout);
    }
    this.waiting.delete(entry);
    entry.state = "finished";
    this.pump();
  }

  private pump(): void {
    if (this.isFast()) {
      this.schedulePump(this.fastUntil);
      return;
    }
    while (this.active < this.maxActive) {
      let best: Entry | null = null;
      let bestDistance = Number.POSITIVE_INFINITY;
      for (const entry of this.waiting) {
        if (!entry.near) continue;
        const d = this.distance(entry.el);
        if (d < bestDistance || (d === bestDistance && best !== null && entry.seq < best.seq)) {
          best = entry;
          bestDistance = d;
        }
      }
      if (!best) return;
      this.waiting.delete(best);
      best.state = "active";
      this.active++;
      const granted = best;
      granted.timeout = this.setTimer(() => {
        if (granted.state !== "active") return;
        logger.debug("library", "poster load slot timed out", { timeoutMs: this.slotTimeoutMs });
        this.finish(granted);
      }, this.slotTimeoutMs);
      granted.start();
    }
  }

  private schedulePump(at: number): void {
    if (this.pumpTimer !== null && this.pumpAt <= at) return;
    if (this.pumpTimer !== null) this.clearTimer(this.pumpTimer);
    this.pumpAt = at;
    this.pumpTimer = this.setTimer(() => {
      this.pumpTimer = null;
      this.pumpAt = Number.POSITIVE_INFINITY;
      this.pump();
    }, Math.max(0, at - this.now()));
  }
}

/**
 * Turns scroll events into a speed per scroller. Each event is compared with
 * the previous one from the same scroller; a first event has no speed.
 */
const PAUSE_MS = 250;
export function createScrollSpeedMeter(now: () => number = () => performance.now()) {
  const last = new WeakMap<object, { top: number; left: number; at: number }>();
  return (target: object, top: number, left: number): number => {
    const at = now();
    const prev = last.get(target);
    last.set(target, { top, left, at });
    if (!prev) return 0;
    const px = Math.abs(top - prev.top) + Math.abs(left - prev.left);
    // After a pause, spread the move over the pause window: a wheel notch
    // stays slow, an A-Z jump (thousands of px in one event) still counts as
    // fast, so rows mounted at its interim landing spots do not start loads.
    if (at - prev.at > PAUSE_MS) return (px * 1000) / PAUSE_MS;
    // Two events in the same frame: count them as one frame apart.
    return (px * 1000) / Math.max(at - prev.at, 8);
  };
}

let shared: PosterLoadScheduler | null = null;
let scrollListening = false;

/** The app-wide scheduler, listening to scrolls anywhere in the document. */
export function getPosterLoadScheduler(): PosterLoadScheduler {
  if (!shared) shared = new PosterLoadScheduler();
  if (!scrollListening && typeof document !== "undefined") {
    scrollListening = true;
    const speedOf = createScrollSpeedMeter();
    // Scroll events do not bubble; a capturing listener sees every scroller.
    document.addEventListener(
      "scroll",
      (event) => {
        const el =
          event.target instanceof Element ? event.target : document.scrollingElement;
        if (!el) return;
        shared?.noteScroll(speedOf(el, el.scrollTop, el.scrollLeft));
      },
      { capture: true, passive: true },
    );
  }
  return shared;
}

/** @internal tests only */
export function _resetPosterLoadSchedulerForTesting(next: PosterLoadScheduler | null = null): void {
  shared = next;
}
