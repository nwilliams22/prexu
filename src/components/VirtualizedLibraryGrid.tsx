/**
 * Virtualized grid for large collections of items.
 * Uses @tanstack/react-virtual for efficient rendering,
 * only mounting items that are visible in the viewport.
 *
 * Supports optional expansion panels: when an item is "expanded",
 * a full-width row is inserted below the row containing that item.
 *
 * For small collections (< 100 items), falls back to
 * the standard CSS grid to keep things simple.
 *
 * Exposes an imperative `scrollToIndex(index)` API via the React 19
 * `ref` prop, so callers (e.g. AlphaJumpBar) can scroll to off-screen
 * items even when virtualization has unmounted them.
 *
 * ── Fixed geometry / sparse item support (prexu-6qi5.1) ──
 *
 * Row count (and therefore total scrollable height) is derived from
 * `itemCount` (defaults to `items.length`), NOT from how many entries in
 * `items` are actually populated. This is what lets a caller (e.g.
 * LibraryView) jump straight to the bottom of a 2000-item section
 * instantly — the virtualizer's geometry spans the whole section from the
 * first paint, independent of what's been fetched.
 *
 * `items` may be a sparse-by-index array (`items[i]` is `undefined` for a
 * not-yet-fetched position) — a fully-populated dense array (the shape
 * every other consumer already passes) is just a special case of the same
 * contract, so existing callers are unaffected. Unfetched slots render via
 * `renderPlaceholder` instead of `renderItem`.
 *
 * `onRangeChange` fires whenever the visible (+ overscan) item range
 * changes, letting a caller wire it to a range-driven fetch hook.
 */

import {
  Fragment,
  useRef,
  useState,
  useCallback,
  useMemo,
  useLayoutEffect,
  useEffect,
  useImperativeHandle,
  type ReactNode,
  type Ref,
} from "react";
import { useVirtualizer, measureElement as measureVirtualElement } from "@tanstack/react-virtual";
import { useBreakpoint } from "../hooks/useBreakpoint";
import type { Breakpoint } from "../hooks/useBreakpoint";
import { logger } from "../services/logger";
import { PosterOffscreenPaintContext } from "./posterPaintContext";

export interface LibraryGridHandle {
  /** Smoothly scroll the grid to the item at the given index. */
  scrollToIndex: (index: number) => void;
  /**
   * The first item of the top visible row, and how far (px, <= 0) that
   * item's top sits from the scroll viewport's top edge. `null` when the
   * grid's first row is still fully below the viewport top (nothing has
   * scrolled past, so a pixel offset is exact) or nothing is rendered.
   */
  getTopAnchor: () => { index: number; offset: number } | null;
  /**
   * Scroll so item `index` sits `offset` px from the viewport top, landing
   * on the measured DOM position rather than estimated row heights
   * (BAD-638). Returns `false` if the grid can't take the jump yet (item
   * count not loaded); the caller retries.
   */
  restoreAnchor: (index: number, offset: number) => boolean;
}

/**
 * Convergence controller for `scrollToIndex` long jumps (prexu-k2mv).
 *
 * A single `scrollToIndex` call isn't enough for a long jump: the
 * virtualizer computes the target offset from ESTIMATED heights for every
 * row between the current scroll position and the target that hasn't been
 * measured yet. On real WebKitGTK layout, rows mounted by the jump measure
 * via `measureElement` well after a fixed handful of animation frames — a
 * ~74-row jump can accumulate enough per-row estimate error that a
 * fixed-count re-issue (the old 3-pass approach) stops while the geometry is
 * still wrong, landing several rows above/below the intended spot in either
 * scroll direction.
 *
 * Instead of counting frames, this loop VERIFIES convergence: after each
 * (re-)issued `scrollToIndex`, it recomputes the target row's expected start
 * offset from the virtualizer's live measurements and compares it with the
 * scroll container's actual `scrollTop`. It keeps re-issuing until:
 *  - they match within `CONVERGENCE_EPSILON_PX` (converged), OR
 *  - the expected offset is clamped by the container's max scroll (the
 *    target is within the last viewport — clamping there is success, not
 *    failure; this is the "Y near the end of a 530-item section" case), OR
 *  - a frame budget expires, in which case it forces a final direct
 *    `scrollTo` to the best-known (already clamped) offset rather than
 *    leaving the viewport visibly wrong.
 *
 * ── Don't converge on estimated geometry (prexu-b2dz) ──
 *
 * `delta == 0` alone is not sufficient evidence of convergence: right after
 * the jump, BOTH the "expected" offset and the scroll container's actual
 * `scrollTop` are derived from the same estimated/placeholder row heights
 * (nothing real has measured yet), so they trivially agree even though the
 * landing range's real content hasn't loaded. A hardware repro showed a
 * single click landing short of the true bottom: the fetch for the landing
 * rows had merely STARTED when convergence declared victory; once those
 * rows populated and measured, total height grew and the earlier "settled"
 * position was no longer correct.
 *
 * So convergence now additionally requires:
 *  - `isTargetPopulated()` is true — the landing row's item slots are all
 *    fetched, or structurally out of range (beyond the section's item
 *    count, so no fetch could ever populate them) — AND
 *  - the container's total scroll height has stopped changing between two
 *    consecutive checks (`heightStable` below).
 *
 * Short hops whose landing row was already populated/measured before the
 * jump satisfy both immediately, so they still settle in ~1 frame exactly
 * as before. Long jumps into never-rendered territory now correctly wait
 * out the fetch instead of settling on placeholder geometry, hence the
 * larger frame budget (`CONVERGENCE_MAX_FRAMES`) below.
 *
 * `clampedAtMax` is computed from the LIVE `scrollTop`/max-scroll at the
 * moment of settling — never from the pre-clamped `expected` value used for
 * the delta check. Reusing `expected` conflated "the raw target offset got
 * clamped down to fit" with "we actually landed at the bottom", which could
 * report `clampedAtMax: true` even for a landing nowhere near the end of
 * the list.
 *
 * Extracted as a free function (rather than inlined in the imperative
 * handle) so it can be unit-tested deterministically with injected frame
 * ticks — real rAF/layout timing on WebKitGTK can't be reproduced in jsdom.
 */
export interface ScrollConvergenceCallbacks {
  /** Recompute the target row's current expected start offset from the
   *  virtualizer's live measurements. Returns `undefined` if the
   *  virtualizer can't answer yet. */
  getExpectedStart: () => number | undefined;
  /** Read the scroll container's actual current `scrollTop`. */
  getScrollTop: () => number;
  /** Read the scroll container's current `scrollHeight` — used only to
   *  detect whether the container's geometry is still moving (rows
   *  populating/measuring), not to compute the target offset. */
  getScrollHeight: () => number;
  /** Read the scroll container's max scrollable offset
   *  (`scrollHeight - clientHeight`). */
  getMaxScroll: () => number;
  /** Re-issue the virtualizer's `scrollToIndex` for the target row. */
  issueScroll: () => void;
  /** Force the scroll container directly to a computed, already-clamped
   *  offset. Used only when the frame budget expires. */
  scrollTo: (offset: number) => void;
  /** Whether the landing row's item slots are all populated (fetched) or
   *  structurally out of range (index >= the section's item count — no
   *  fetch could ever populate them). While false, a matching delta is
   *  meaningless: it only reflects agreement between two estimates, not
   *  real measured geometry. */
  isTargetPopulated: () => boolean;
  onSettled?: () => void;
}

/** ~2px — small enough to be visually exact, large enough to tolerate
 *  sub-pixel rounding between the virtualizer's math and the DOM. */
export const CONVERGENCE_EPSILON_PX = 2;
/** ~30 frames before giving up on verification and forcing a final
 *  corrective scroll — large enough to give the landing range's fetch +
 *  measure round trip a real chance to finish before we give up on it (see
 *  prexu-b2dz: the previous, shorter budget existed only to bound estimate
 *  refinement, not to wait out a network fetch). */
export const CONVERGENCE_MAX_FRAMES = 30;
/** Frames (~0.5 s) a restored scroll anchor is held while landed rows measure. */
const ANCHOR_HOLD_FRAMES = 30;
/** Upper bound (~2 s) on frames spent re-aiming at a restored anchor whose
 *  cell is not mounted yet (column count still settling, rows measuring). */
const ANCHOR_MAX_FRAMES = 120;

/**
 * Row (in the virtualizer's row model) that holds item `index`, derived from
 * the CURRENT rows and column count. Callers must re-derive it on every
 * frame of a jump: the column count can change after the jump starts (the
 * A–Z gutter appearing narrows the grid from 5 to 4 columns), and an open
 * expansion panel adds a row, so a row index computed once goes stale
 * (BAD-638: a saved anchor of item 304 landed on item 240).
 */
export function rowIndexForItem<T>(
  rows: readonly VirtualRow<T>[],
  index: number,
  cols: number,
): number {
  const guess = Math.floor(index / Math.max(1, cols));
  const holds = (row: VirtualRow<T> | undefined) =>
    row?.type === "cards" && index >= row.startIndex && index < row.startIndex + row.items.length;
  if (holds(rows[guess])) return guess;
  // Expansion rows only shift later rows down, so scan forward from the guess.
  for (let r = Math.min(guess, rows.length - 1); r >= 0 && r < rows.length; r++) {
    if (holds(rows[r])) return r;
  }
  return Math.min(guess, Math.max(0, rows.length - 1));
}

/**
 * Runs the convergence loop described above. Call once per `scrollToIndex`
 * jump, immediately after issuing the initial (synchronous) scroll. Returns
 * a `cancel` function — call it when a new jump arrives or the component
 * unmounts so competing loops never fight over scroll position.
 */
export function runScrollConvergence(
  callbacks: ScrollConvergenceCallbacks,
  requestFrame: (tick: () => void) => void = (cb) => {
    requestAnimationFrame(cb);
  },
): () => void {
  let cancelled = false;
  let frame = 0;
  // Captured before the first scheduled frame, reflecting the container's
  // geometry right after the caller's initial synchronous scrollToIndex
  // call. Comparing frame 1 against this baseline (rather than requiring
  // two SCHEDULED frames to elapse) is what lets an already-measured short
  // hop still settle in a single frame.
  let prevScrollHeight = callbacks.getScrollHeight();

  const tick = () => {
    if (cancelled) return;
    frame++;

    const scrollHeight = callbacks.getScrollHeight();
    const maxScroll = Math.max(0, callbacks.getMaxScroll());
    const scrollTop = callbacks.getScrollTop();
    const rawExpected = callbacks.getExpectedStart();
    const expected =
      rawExpected === undefined ? undefined : Math.max(0, Math.min(rawExpected, maxScroll));

    const heightStable = Math.abs(scrollHeight - prevScrollHeight) <= CONVERGENCE_EPSILON_PX;
    prevScrollHeight = scrollHeight;

    if (expected !== undefined) {
      const delta = expected - scrollTop;
      const deltaConverged = Math.abs(delta) <= CONVERGENCE_EPSILON_PX;

      if (deltaConverged && heightStable && callbacks.isTargetPopulated()) {
        logger.debug("library", "scroll convergence settled", {
          frames: frame,
          delta,
          // Live values, NOT the pre-clamped `expected` above — see the
          // prexu-b2dz doc comment on this function.
          clampedAtMax: scrollTop >= maxScroll - CONVERGENCE_EPSILON_PX,
        });
        callbacks.onSettled?.();
        return;
      }
    }

    if (frame >= CONVERGENCE_MAX_FRAMES) {
      const finalTarget = expected ?? scrollTop;
      logger.debug("library", "scroll convergence budget expired, forcing final offset", {
        frames: frame,
        finalTarget,
      });
      callbacks.scrollTo(finalTarget);
      callbacks.onSettled?.();
      return;
    }

    callbacks.issueScroll();
    requestFrame(tick);
  };

  requestFrame(tick);

  return () => {
    cancelled = true;
  };
}

/**
 * Walk up from `el` to find the nearest scrollable ancestor (overflow-y
 * auto/scroll), falling back to `document.documentElement` for whole-page
 * scrolling. Shared by every virtualizer in the app (grid or row/list mode)
 * so they all locate the same scroll container the same way.
 */
export function findScrollAncestor(el: HTMLElement | null): Element {
  let current = el?.parentElement ?? null;
  while (current) {
    const overflow = getComputedStyle(current).overflowY;
    if (overflow === "auto" || overflow === "scroll") return current;
    current = current.parentElement;
  }
  return document.documentElement;
}

interface VirtualizedLibraryGridProps<T> {
  /** Sparse-by-index item store: `items[i]` may be `undefined` for a
   *  not-yet-fetched position. A fully-populated `T[]` (every existing
   *  caller) is a valid special case of this same contract. */
  items: (T | undefined)[];
  renderItem: (item: T, index: number) => ReactNode;
  /** Key extractor for stable row identity */
  getKey: (item: T, index: number) => string;
  /**
   * Total number of logical items in the section (defaults to
   * `items.length`). Row count and total scrollable height are derived from
   * this, NOT from how much of `items` is actually populated — this is what
   * lets the grid render fixed, fetch-independent geometry.
   */
  itemCount?: number;
  /** Render function for an unfetched slot (defaults to rendering nothing —
   *  callers backing a sparse store should pass e.g. a `SkeletonCard`). */
  renderPlaceholder?: (index: number) => ReactNode;
  /**
   * Fires whenever the visible (+ small overscan) item index range changes —
   * on scroll, resize, or an imperative `scrollToIndex` jump. Wire this to a
   * range-driven fetch hook so pages are requested for whatever's about to
   * be seen rather than in strict append order.
   */
  onRangeChange?: (startIndex: number, endIndex: number) => void;
  /** Minimum column width in px; overrides the breakpoint default (the
   *  library passes its Poster Size setting here, BAD-663). */
  minItemWidth?: number;
  /** Estimated item height in px (default: 340) */
  estimateHeight?: number;
  /**
   * Remember the measured card-row height under this key for the session,
   * so a remount (Back to the page) estimates every row exactly from the
   * first render instead of starting from `estimateHeight` (BAD-668). Only
   * set it where every card row on the page has the same height.
   */
  rowSizeCacheKey?: string;
  /** Minimum item count to enable virtualization (default: 100) */
  virtualizeThreshold?: number;
  /** The key of the currently expanded item (if any) */
  expandedKey?: string | null;
  /** Render function for the expansion panel */
  renderExpansion?: (item: T) => ReactNode;
  /** Content to prepend to the grid (rendered above items, e.g. skeletons) */
  header?: ReactNode;
  /** Content to append to the grid (rendered below items, e.g. loading skeletons) */
  footer?: ReactNode;
  /** React 19 ref-as-prop: receives the imperative scroll handle */
  ref?: Ref<LibraryGridHandle>;
}

const GRID_MIN_WIDTH_PX: Record<Breakpoint, number> = {
  mobile: 150,
  tablet: 170,
  desktop: 185,
  large: 215,
};

/** Learned card-row heights by `${rowSizeCacheKey}:${cols}` (BAD-668). */
const learnedRowSizes = new Map<string, number>();

const GAP_X = 12; // 0.75rem
const GAP_Y = 20; // 1.25rem

export type VirtualRow<T> =
  | { type: "cards"; items: (T | undefined)[]; startIndex: number }
  | { type: "expansion"; item: T };

function VirtualizedLibraryGrid<T>({
  items,
  renderItem,
  getKey,
  itemCount,
  renderPlaceholder,
  onRangeChange,
  estimateHeight = 340,
  minItemWidth,
  rowSizeCacheKey,
  virtualizeThreshold = 100,
  expandedKey,
  renderExpansion,
  header,
  footer,
  ref,
}: VirtualizedLibraryGridProps<T>) {
  const bp = useBreakpoint();
  const minWidth = minItemWidth ?? GRID_MIN_WIDTH_PX[bp];
  const parentRef = useRef<HTMLDivElement>(null);
  const [cols, setCols] = useState(4);
  const [colWidth, setColWidth] = useState(0);
  const [highlightedIndex, setHighlightedIndex] = useState<number | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearHighlight = useCallback(() => {
    if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
    highlightTimer.current = null;
    setHighlightedIndex(null);
  }, []);
  const highlightLanding = useCallback((index: number) => {
    const target = parentRef.current?.querySelector<HTMLElement>(`[data-grid-index="${index}"]`);
    const scroll = findScrollAncestor(parentRef.current);
    if (!target || scroll.scrollTop < scroll.scrollHeight - scroll.clientHeight - CONVERGENCE_EPSILON_PX) return;
    const top = scroll === document.documentElement ? 0 : scroll.getBoundingClientRect().top + scroll.clientTop;
    // Read the rendered position: the virtualizer's offset API already clamps
    // to max scroll, so it cannot distinguish a top-aligned row from this case.
    if (target.getBoundingClientRect().top <= top + CONVERGENCE_EPSILON_PX) return;
    setHighlightedIndex(index);
    highlightTimer.current = setTimeout(clearHighlight, 1600);
  }, [clearHighlight]);
  const totalCount = itemCount ?? items.length;
  const virtualize = totalCount >= virtualizeThreshold;

  // Recalculate columns on resize — use useLayoutEffect so the first
  // measurement happens synchronously before paint, avoiding a flash
  // where items are grouped with the stale default column count.
  useLayoutEffect(() => {
    const el = parentRef.current;
    if (!el) return;

    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) {
        const c = Math.max(1, Math.floor((w + GAP_X) / (minWidth + GAP_X)));
        setCols(c);
        setColWidth(Math.floor((w - (c - 1) * GAP_X) / c));
      }
    };

    measure();

    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [minWidth]);

  // Build the row model for virtualized path; keep call unconditional so
  // the hook order stays stable when totalCount crosses the threshold.
  // Bounded by `totalCount` (the SECTION size), not `items.length` — a row
  // exists for every position in the section even if nothing has been
  // fetched there yet, so scrollToIndex and the virtualizer's total height
  // are never blocked on a fetch.
  const rows = useMemo(() => {
    if (!virtualize) return [] as VirtualRow<T>[];
    const result: VirtualRow<T>[] = [];
    for (let i = 0; i < totalCount; i += cols) {
      const end = Math.min(i + cols, totalCount);
      const rowItems: (T | undefined)[] = [];
      for (let idx = i; idx < end; idx++) rowItems.push(items[idx]);
      result.push({ type: "cards", items: rowItems, startIndex: i });
      if (expandedKey && renderExpansion) {
        const expandedItem = rowItems.find(
          (item, idx) => item !== undefined && getKey(item, i + idx) === expandedKey,
        );
        if (expandedItem) {
          result.push({ type: "expansion", item: expandedItem });
        }
      }
    }
    return result;
  }, [virtualize, items, cols, expandedKey, renderExpansion, getKey]);

  const getScrollElement = useCallback(
    () => findScrollAncestor(parentRef.current),
    [],
  );

  // ── Row geometry (BAD-668) ──
  // Every card row in a section has the same height, so once one has been
  // measured, that height (not `estimateHeight`) is the estimate for every
  // unmeasured row, and it is also each card row's min-height so a row of
  // skeletons occupies exactly the space its loaded cards will. Without this,
  // a deep jump placed never-measured rows at estimated offsets (360px apart
  // for 292px skeleton rows and 349px real rows), leaving empty bands that
  // only closed as rows re-measured and shifted, and every remeasure above
  // the viewport corrected `scrollTop`. Reset when the column count or the
  // column width changes, because fluid cards change height with their
  // column width (cards fill their column since BAD-663, so a narrower
  // window with the same column count has shorter rows).
  const rowSizeKey = rowSizeCacheKey ? `${rowSizeCacheKey}:${cols}:${colWidth}` : null;
  const cardRowSizeRef = useRef<number | null>(null);
  const [cardRowSize, setCardRowSize] = useState<number | null>(null);
  useLayoutEffect(() => {
    const cached = rowSizeKey ? (learnedRowSizes.get(rowSizeKey) ?? null) : null;
    cardRowSizeRef.current = cached;
    setCardRowSize(cached);
  }, [rowSizeKey]);
  const measureRow = useCallback(
    (
      element: Element,
      entry: ResizeObserverEntry | undefined,
      instance: Parameters<typeof measureVirtualElement>[2],
    ) => {
      const size = measureVirtualElement(element, entry, instance);
      if (
        element instanceof HTMLElement &&
        element.dataset.rowKind === "cards" &&
        size > (cardRowSizeRef.current ?? 0) + 0.5
      ) {
        cardRowSizeRef.current = size;
        if (rowSizeKey) learnedRowSizes.set(rowSizeKey, size);
        setCardRowSize(size);
        logger.debug("library", "grid card row height learned", { size, cols });
      }
      return size;
    },
    [cols, rowSizeKey],
  );

  // The rows container sits below the grid header and whatever the page
  // renders above the grid (title, filter bar), so its offset inside the
  // scroll container is the virtualizer's scrollMargin. Without it the
  // visible range, `scrollToIndex` targets and size-change scroll
  // corrections were all off by that height. Re-read after every render:
  // content above the grid can change height without the grid resizing.
  const rowsContainerRef = useRef<HTMLDivElement>(null);
  const [scrollMargin, setScrollMargin] = useState(0);
  useLayoutEffect(() => {
    const container = rowsContainerRef.current;
    if (!virtualize || !container) return;
    const scrollElement = getScrollElement();
    const viewportTop =
      scrollElement === document.documentElement
        ? 0
        : scrollElement.getBoundingClientRect().top + scrollElement.clientTop;
    const margin = Math.round(
      container.getBoundingClientRect().top - viewportTop + scrollElement.scrollTop,
    );
    if (Math.abs(margin - scrollMargin) >= 1) setScrollMargin(margin);
  });

  const virtualizer = useVirtualizer({
    count: virtualize ? rows.length : 0,
    getScrollElement,
    estimateSize: (index) => {
      const row = rows[index];
      if (row?.type === "expansion") return 300;
      return cardRowSizeRef.current ?? estimateHeight + GAP_Y;
    },
    measureElement: measureRow,
    scrollMargin,
    overscan: 3,
  });

  // Stash the latest virtualizer in a ref so the imperative handle never
  // closes over a stale instance (the virtualizer object itself changes
  // identity on each render).
  const virtualizerRef = useRef(virtualizer);
  virtualizerRef.current = virtualizer;

  // A newly learned (or reset) card-row height must reach rows that were
  // laid out with the old estimate, not only rows after the next measured
  // one: rebuild every offset with it, then re-read the rows on screen so
  // their real sizes (e.g. an expansion panel) are kept.
  useLayoutEffect(() => {
    if (!virtualize) return;
    const v = virtualizerRef.current;
    v.measure();
    parentRef.current
      ?.querySelectorAll<HTMLElement>("[data-index]")
      .forEach((element) => v.measureElement(element));
  }, [cardRowSize, virtualize]);

  // Latest row model, read by the convergence loop's `isTargetPopulated`
  // check (prexu-b2dz) so it always sees the current fetch state of
  // whatever rows are visible at the landing position, even though the
  // loop itself lives outside React's render cycle.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  // Latest column count, for the same reason: a jump's target row is
  // re-derived on every frame (see rowIndexForItem).
  const colsRef = useRef(cols);
  colsRef.current = cols;
  const liveRowFor = useCallback(
    (index: number) => rowIndexForItem(rowsRef.current, index, colsRef.current),
    [],
  );

  // Always read the latest onRangeChange without making the range-change
  // effect below depend on its identity (callers typically pass a fresh
  // closure each render).
  const onRangeChangeRef = useRef(onRangeChange);
  onRangeChangeRef.current = onRangeChange;

  // Cancel function for any in-flight scrollToIndex convergence loop (see
  // runScrollConvergence above). A new jump must supersede the previous
  // one's loop, and unmount must not leave a loop running against a
  // detached scroll container.
  const convergenceCancelRef = useRef<(() => void) | null>(null);
  useEffect(() => {
    return () => {
      convergenceCancelRef.current?.();
      if (highlightTimer.current !== null) clearTimeout(highlightTimer.current);
    };
  }, []);

  const virtualItemsForRange = virtualize ? virtualizer.getVirtualItems() : [];
  const firstVisibleRow = virtualItemsForRange[0]?.index;
  const lastVisibleRow = virtualItemsForRange[virtualItemsForRange.length - 1]?.index;

  // Notify the caller of the visible (+ virtualizer overscan) item range
  // whenever it changes — this is what drives range-keyed fetching. Reading
  // primitive row indices (rather than the virtual-items array, which is a
  // new reference every render) keeps this effect from firing on unrelated
  // re-renders.
  useEffect(() => {
    if (!virtualize || firstVisibleRow === undefined || lastVisibleRow === undefined) return;
    const firstRow = rows[firstVisibleRow];
    const lastRow = rows[lastVisibleRow];
    const startIndex = firstRow?.type === "cards" ? firstRow.startIndex : firstVisibleRow * cols;
    const endIndex =
      lastRow?.type === "cards"
        ? Math.min(lastRow.startIndex + lastRow.items.length, totalCount)
        : Math.min((lastVisibleRow + 1) * cols, totalCount);
    logger.trace("library", "grid visible range changed", { startIndex, endIndex });
    onRangeChangeRef.current?.(startIndex, endIndex);
  }, [virtualize, firstVisibleRow, lastVisibleRow, rows, cols, totalCount]);

  // Non-virtualized (small collection) path renders everything at once, so
  // the whole section is "the visible range" — report it once so ensureRange
  // can fill in any unfetched slots.
  useEffect(() => {
    if (virtualize || totalCount === 0) return;
    onRangeChangeRef.current?.(0, totalCount);
  }, [virtualize, totalCount]);

  useImperativeHandle(
    ref,
    (): LibraryGridHandle => ({
      getTopAnchor: () => {
        const parent = parentRef.current;
        if (!parent) return null;
        const viewportTop = getScrollElement().getBoundingClientRect().top;
        const cells = parent.querySelectorAll<HTMLElement>("[data-grid-index]");
        if (cells.length === 0) return null;
        let best: { index: number; offset: number } | null = null;
        for (const cell of cells) {
          const rect = cell.getBoundingClientRect();
          // First cell (in index order) whose bottom is below the viewport top.
          if (rect.bottom <= viewportTop + 1) continue;
          const index = Number(cell.dataset.gridIndex);
          if (!Number.isFinite(index)) continue;
          if (!best || index < best.index) best = { index, offset: rect.top - viewportTop };
        }
        if (!best) return null;
        // Header still on screen above row 0: the plain pixel offset is exact.
        if (best.index === 0 && best.offset >= 0) return null;
        const rowStart = best.index - (best.index % Math.max(1, cols));
        if (rowStart !== best.index) {
          const rowCell = parent.querySelector<HTMLElement>(`[data-grid-index="${rowStart}"]`);
          if (rowCell) best = { index: rowStart, offset: rowCell.getBoundingClientRect().top - viewportTop };
        }
        return best;
      },
      restoreAnchor: (index: number, offset: number) => {
        if (index < 0 || totalCount === 0 || index >= totalCount) return false;
        convergenceCancelRef.current?.();
        convergenceCancelRef.current = null;
        clearHighlight();
        const scrollElement = getScrollElement();
        let cancelled = false;
        // Pixel correction against the item's real, measured position.
        const correct = () => {
          const cell = parentRef.current?.querySelector<HTMLElement>(`[data-grid-index="${index}"]`);
          if (!cell) return null;
          const delta =
            cell.getBoundingClientRect().top - scrollElement.getBoundingClientRect().top - offset;
          if (Math.abs(delta) >= 1) scrollElement.scrollTop += delta;
          return delta;
        };
        // Rows mounted around the landing spot are measured over the next
        // frames and can shift it; hold the anchor for a short window, and
        // let go the moment the user scrolls. While the anchor's cell is not
        // mounted (the column count changed after the jump, so the item now
        // sits in another row), aim at its live row again instead of
        // counting the frame as held.
        const settle = () => {
          let frames = 0;
          let heldFrames = 0;
          let firstCorrection: number | null = null;
          const userEvents = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
          const stop = () => {
            cancelled = true;
          };
          const release = () => {
            for (const type of userEvents) scrollElement.removeEventListener(type, stop);
          };
          for (const type of userEvents) {
            scrollElement.addEventListener(type, stop, { passive: true });
          }
          const tick = () => {
            if (cancelled) {
              release();
              return;
            }
            const delta = correct();
            if (delta === null) {
              if (virtualize) {
                virtualizerRef.current.scrollToIndex(liveRowFor(index), {
                  align: "start",
                  behavior: "auto",
                });
              }
            } else {
              heldFrames++;
              if (firstCorrection === null) firstCorrection = delta;
            }
            frames++;
            if (heldFrames < ANCHOR_HOLD_FRAMES && frames < ANCHOR_MAX_FRAMES) {
              requestAnimationFrame(tick);
            } else {
              release();
              logger.debug("library", "scroll anchor restored", {
                index,
                offset,
                cols: colsRef.current,
                frames,
                mounted: heldFrames > 0,
                correction: Math.round(firstCorrection ?? 0),
              });
            }
          };
          tick();
        };
        if (!virtualize) {
          settle();
          return true;
        }
        virtualizerRef.current.scrollToIndex(liveRowFor(index), { align: "start", behavior: "auto" });
        const cancelConvergence = runScrollConvergence({
          onSettled: () => {
            // One more frame so the landed rows are mounted and measured.
            requestAnimationFrame(() => {
              if (!cancelled) settle();
            });
          },
          getExpectedStart: () =>
            virtualizerRef.current.getOffsetForIndex(liveRowFor(index), "start")?.[0],
          getScrollTop: () => scrollElement.scrollTop,
          getScrollHeight: () => scrollElement.scrollHeight,
          getMaxScroll: () => scrollElement.scrollHeight - scrollElement.clientHeight,
          issueScroll: () => {
            virtualizerRef.current.scrollToIndex(liveRowFor(index), {
              align: "start",
              behavior: "auto",
            });
          },
          scrollTo: (top) => {
            scrollElement.scrollTop = top;
          },
          isTargetPopulated: () => true,
        });
        convergenceCancelRef.current = () => {
          cancelled = true;
          cancelConvergence();
        };
        return true;
      },
      scrollToIndex: (index: number) => {
        if (index < 0) return;
        // A new jump (e.g. rapid alphabet-bar clicks) must supersede any
        // in-flight convergence loop from a previous jump — otherwise the
        // two would keep re-issuing scrollToIndex against each other's
        // targets and neither would ever land.
        convergenceCancelRef.current?.();
        convergenceCancelRef.current = null;
        clearHighlight();

        if (virtualize) {
          const rowIndex = liveRowFor(index);
          const v = virtualizerRef.current;
          // Initial pass uses estimated row heights for any unmeasured rows
          // between the current scroll position and the target — for an
          // alphabet jump that may cover hundreds of unmeasured rows, even a
          // small per-row estimate error compounds (e.g. 10px × 200 rows =
          // 2000px short). `align: "start"` puts the target row at the TOP
          // of the viewport (behaviour the user expects for an alphabet
          // jump). `behavior: "auto"` (instant) avoids smooth-scroll
          // animation latency that would otherwise mask the convergence
          // loop's per-frame correction.
          v.scrollToIndex(rowIndex, { align: "start", behavior: "auto" });
          logger.debug("library", "scrollToIndex jump issued", { index, rowIndex, cols });

          const scrollElement = getScrollElement();
          convergenceCancelRef.current = runScrollConvergence({
            onSettled: () => highlightLanding(index),
            getExpectedStart: () => {
              const offsetInfo = virtualizerRef.current.getOffsetForIndex(liveRowFor(index), "start");
              return offsetInfo?.[0];
            },
            getScrollTop: () => scrollElement.scrollTop,
            getScrollHeight: () => scrollElement.scrollHeight,
            getMaxScroll: () => scrollElement.scrollHeight - scrollElement.clientHeight,
            issueScroll: () => {
              virtualizerRef.current.scrollToIndex(liveRowFor(index), {
                align: "start",
                behavior: "auto",
              });
            },
            scrollTo: (offset) => {
              scrollElement.scrollTop = offset;
            },
            // Whether every currently-visible row's item slots (per the
            // virtualizer's own live range, which tracks the in-flight
            // scroll position) are fetched or structurally out of range.
            // Sparse (unfetched) slots inside a "cards" row block
            // convergence; an empty visible-items list (nothing mounted
            // yet to check) doesn't block it.
            isTargetPopulated: () => {
              const visible = virtualizerRef.current.getVirtualItems();
              if (visible.length === 0) return true;
              return visible.every((virtualItem) => {
                const row = rowsRef.current[virtualItem.index];
                if (!row || row.type !== "cards") return true;
                return row.items.every((item) => item !== undefined);
              });
            },
          });
          return;
        }
        const target = parentRef.current?.querySelector<HTMLElement>(
          `[data-grid-index="${index}"]`,
        );
        target?.scrollIntoView({ behavior: "auto", block: "start" });
        let cancelled = false;
        requestAnimationFrame(() => {
          if (!cancelled) highlightLanding(index);
        });
        convergenceCancelRef.current = () => { cancelled = true; };
      },
    }),
    [virtualize, cols, totalCount, getScrollElement, clearHighlight, highlightLanding, liveRowFor],
  );

  // For small item counts, use a simple CSS grid (no virtualization overhead).
  // Bounded by totalCount (not items.length) so an unfetched slot still gets
  // a grid cell — rendered via renderPlaceholder instead of renderItem.
  if (!virtualize) {
    return (
      <div ref={parentRef}>
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(auto-fill, minmax(${minWidth}px, 1fr))`,
            gap: `${GAP_Y}px ${GAP_X}px`,
          }}
        >
          {header}
          {Array.from({ length: totalCount }, (_, i) => {
            const item = items[i];
            // The expansion panel spans the grid after the last cell of the
            // expanded item's row, as the virtualized path does. `cols` uses
            // the same column formula as auto-fill below.
            let expanded: T | undefined;
            if (expandedKey && renderExpansion && (i % cols === cols - 1 || i === totalCount - 1)) {
              for (let j = i - (i % cols); j <= i; j++) {
                const candidate = items[j];
                if (candidate !== undefined && getKey(candidate, j) === expandedKey) expanded = candidate;
              }
            }
            return (
              <Fragment key={item ? getKey(item, i) : `placeholder-${i}`}>
                <div data-grid-index={i} className={highlightedIndex === i ? "library-jump-highlight" : undefined}>
                  {item !== undefined ? renderItem(item, i) : renderPlaceholder?.(i) ?? null}
                </div>
                {expanded !== undefined && <div style={{ gridColumn: "1 / -1" }}>{renderExpansion!(expanded)}</div>}
              </Fragment>
            );
          })}
          {footer}
        </div>
      </div>
    );
  }

  // Rows here are mounted only near the viewport, so cards must paint as
  // soon as they mount (see PosterOffscreenPaintContext). overflow-anchor:
  // none — the virtualizer already corrects scrollTop for size changes above
  // the viewport; browser scroll anchoring on top of that double-corrects.
  // The context provider sits INSIDE the wrapper so this div is the same DOM
  // node as the non-virtualized branch's: the column ResizeObserver above
  // observes it and must keep doing so when the item count crosses the
  // virtualization threshold.
  return (
    <div ref={parentRef} style={{ overflowAnchor: "none" }}>
      <PosterOffscreenPaintContext.Provider value={false}>
        {header && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              gap: `${GAP_Y}px ${GAP_X}px`,
              marginBottom: totalCount > 0 ? `${GAP_Y}px` : 0,
            }}
          >
            {header}
          </div>
        )}

        <div
          ref={rowsContainerRef}
          style={{
            height: `${virtualizer.getTotalSize()}px`,
            width: "100%",
            position: "relative",
          }}
        >
          {virtualizer.getVirtualItems().map((virtualRow) => {
            const row = rows[virtualRow.index];
            if (!row) return null;

            if (row.type === "expansion") {
              return (
                <div
                  key={`expansion-${virtualRow.index}`}
                  data-index={virtualRow.index}
                  ref={virtualizer.measureElement}
                  style={{
                    position: "absolute",
                    top: 0,
                    left: 0,
                    width: "100%",
                    transform: `translateY(${virtualRow.start - scrollMargin}px)`,
                  }}
                >
                  {renderExpansion!(row.item)}
                </div>
              );
            }

            return (
              <div
                key={`row-${virtualRow.index}`}
                data-index={virtualRow.index}
                data-row-kind="cards"
                ref={virtualizer.measureElement}
                style={{
                  position: "absolute",
                  top: 0,
                  left: 0,
                  width: "100%",
                  transform: `translateY(${virtualRow.start - scrollMargin}px)`,
                  display: "grid",
                  gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                  gap: `0 ${GAP_X}px`,
                  alignItems: "start",
                  paddingBottom: `${GAP_Y}px`,
                  boxSizing: "border-box",
                  minHeight: cardRowSize ?? undefined,
                }}
              >
                {row.items.map((item, colIndex) => {
                  const index = row.startIndex + colIndex;
                  return (
                    <div key={item !== undefined ? getKey(item, index) : `placeholder-${index}`} data-grid-index={index} className={highlightedIndex === index ? "library-jump-highlight" : undefined}>
                      {item !== undefined ? renderItem(item, index) : renderPlaceholder?.(index) ?? null}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>

        {footer && (
          <div
            style={{
              display: "grid",
              gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
              gap: `${GAP_Y}px ${GAP_X}px`,
              marginTop: totalCount > 0 ? 0 : undefined,
            }}
          >
            {footer}
          </div>
        )}
      </PosterOffscreenPaintContext.Provider>
    </div>
  );
}

export default VirtualizedLibraryGrid;
