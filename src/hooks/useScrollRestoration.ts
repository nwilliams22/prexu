import { useEffect, useLayoutEffect, useRef } from "react";
import { useLocation, useNavigationType } from "react-router-dom";
import { logger } from "../services/logger";

const STORAGE_PREFIX = "prexu_scroll_";

/**
 * A page-supplied, item-based scroll anchor (BAD-638). Pages with a
 * virtualised grid whose row heights are only estimated until measured
 * cannot be restored accurately from a raw pixel offset — the same pixel
 * value lands rows away from the item that was on screen. They describe the
 * position as "this item index was the first visible row" instead and
 * restore by scrolling the virtualiser to that index.
 */
export interface ScrollAnchor {
  /** Index of the first item in the top visible row. */
  index: number;
  /** Px from the viewport top to that item's top (<= 0 when partly scrolled past). */
  offset?: number;
  /** Stable key (e.g. ratingKey) of that item, for logging/diagnostics. */
  key?: string;
}

export interface ScrollAnchorAdapter {
  /**
   * Capture the current anchor, or `null` when a pixel offset is accurate
   * enough (e.g. the page header is still on screen, so no estimated rows
   * sit above the viewport).
   */
  capture: () => ScrollAnchor | null;
  /**
   * Try to restore `anchor`. Return `false` if the page isn't ready yet
   * (grid not mounted, item count unknown) so the hook retries on the next
   * DOM mutation; `true` once the restore has been issued.
   */
  restore: (anchor: ScrollAnchor) => boolean;
}

export interface UseScrollRestorationOptions {
  /**
   * Called synchronously the moment a saved scroll position is actually
   * applied — lets a page log how long restoration took to land (e.g.
   * LibraryView tagging it against the navigation action, prexu-5f12).
   * `restoredTo` is the pixel offset, or the anchor index for anchor restores.
   */
  onRestore?: (info: { restoredTo: number; anchor?: ScrollAnchor }) => void;
  /** Item-based anchor capture/restore; see {@link ScrollAnchorAdapter}. */
  anchor?: ScrollAnchorAdapter;
}

interface SavedPosition {
  top: number;
  anchor?: ScrollAnchor;
}

function parseSaved(raw: string | null): SavedPosition | null {
  if (!raw) return null;
  // Legacy format: a bare pixel number.
  if (/^\d+$/.test(raw)) return { top: parseInt(raw, 10) };
  try {
    const parsed = JSON.parse(raw) as SavedPosition;
    if (typeof parsed?.top !== "number") return null;
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Drop every saved scroll position. Called once at app start (main.tsx) so a
 * restart, crash recovery or a webview that restores its session storage
 * can never bring a position back: a fresh launch always opens at the top.
 */
export function clearSavedScrollPositions(storage: Storage = sessionStorage): void {
  const keys: string[] = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (key?.startsWith(STORAGE_PREFIX)) keys.push(key);
  }
  for (const key of keys) storage.removeItem(key);
}

/**
 * Saves and restores the scroll position of the <main> scroll container.
 *
 * Behaviour (BAD-638, documented in docs/scroll-restoration.md):
 * - **Back/Forward (POP)** restores the position saved when the page was
 *   left — by item anchor when the page supplies one, else by pixel offset.
 * - **Fresh entry (PUSH/REPLACE)** — sidebar click, switching libraries,
 *   any in-app link — starts at the top, and discards the saved position.
 * - **App launch** starts at the top: saved positions are cleared at startup
 *   (see {@link clearSavedScrollPositions}), and the router's initial POP
 *   therefore finds nothing to restore.
 *
 * Implementation notes:
 * - Tracks the scroll position in a ref (updated on every scroll event).
 * - Saves via useLayoutEffect cleanup, which runs BEFORE the DOM is torn
 *   down; a useEffect cleanup would see scrollTop already reset to 0.
 * - Restores via a MutationObserver that waits for async content to render.
 */
export function useScrollRestoration(options?: UseScrollRestorationOptions) {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const storageKey = STORAGE_PREFIX + pathname;
  const scrollRef = useRef(0);
  const restoredRef = useRef(false);
  // True while a saved position is waiting to be applied. Leaving the page
  // (or StrictMode's simulated unmount) in that window must not overwrite
  // the saved position with the not-yet-restored scrollTop.
  const pendingRestoreRef = useRef(false);
  const onRestoreRef = useRef(options?.onRestore);
  onRestoreRef.current = options?.onRestore;
  const anchorRef = useRef(options?.anchor);
  anchorRef.current = options?.anchor;
  // Navigation type at mount time of this pathname; read inside the effect
  // without making it a dependency (it must not re-run the restore).
  const navTypeRef = useRef(navigationType);
  navTypeRef.current = navigationType;

  useLayoutEffect(() => {
    return () => {
      if (pendingRestoreRef.current) return;
      const saved: SavedPosition = { top: scrollRef.current };
      if (scrollRef.current > 0) {
        try {
          const anchor = anchorRef.current?.capture() ?? null;
          if (anchor) saved.anchor = anchor;
        } catch (error) {
          logger.debug("scroll", "anchor capture failed", { error: String(error) });
        }
      }
      sessionStorage.setItem(storageKey, JSON.stringify(saved));
    };
  }, [storageKey]);

  useEffect(() => {
    const main = document.querySelector("main");
    if (!main) return;

    restoredRef.current = false;
    const isPop = navTypeRef.current === "POP";
    const saved = isPop ? parseSaved(sessionStorage.getItem(storageKey)) : null;
    if (!isPop) {
      // Fresh entry: forget the old position and start at the top, even if
      // the shared <main> container is still scrolled from the previous page.
      sessionStorage.removeItem(storageKey);
      main.scrollTop = 0;
    }
    scrollRef.current = main.scrollTop;

    const targetScroll = saved && saved.top > 0 ? saved.top : 0;
    const targetAnchor = saved?.anchor;
    const wantsRestore = targetScroll > 0 || targetAnchor !== undefined;
    pendingRestoreRef.current = wantsRestore;
    logger.debug("scroll", "route scroll entry", {
      pathname: storageKey.slice(STORAGE_PREFIX.length),
      navigationType: navTypeRef.current,
      restoreTop: targetScroll,
      restoreAnchorIndex: targetAnchor?.index,
    });

    function tryRestore() {
      if (restoredRef.current || !wantsRestore) return;
      if (targetAnchor && anchorRef.current) {
        if (anchorRef.current.restore(targetAnchor)) {
          restoredRef.current = true;
          pendingRestoreRef.current = false;
          scrollRef.current = main!.scrollTop;
          onRestoreRef.current?.({ restoredTo: targetAnchor.index, anchor: targetAnchor });
        }
        return;
      }
      if (main!.scrollHeight >= targetScroll) {
        main!.scrollTop = targetScroll;
        scrollRef.current = targetScroll;
        restoredRef.current = true;
        pendingRestoreRef.current = false;
        onRestoreRef.current?.({ restoredTo: targetScroll });
      }
    }

    const rafId = requestAnimationFrame(tryRestore);

    let observer: MutationObserver | null = null;
    let safetyTimer: ReturnType<typeof setTimeout> | null = null;

    if (wantsRestore) {
      observer = new MutationObserver(() => {
        tryRestore();
        if (restoredRef.current && observer) {
          observer.disconnect();
          observer = null;
          if (safetyTimer) clearTimeout(safetyTimer);
        }
      });
      observer.observe(main, { childList: true, subtree: true });

      safetyTimer = setTimeout(() => {
        if (observer) {
          tryRestore();
          observer.disconnect();
          observer = null;
        }
        // Gave up: from here on, the live position is what gets saved.
        pendingRestoreRef.current = false;
      }, 5000);
    }

    const handleScroll = () => {
      scrollRef.current = main.scrollTop;
    };
    main.addEventListener("scroll", handleScroll, { passive: true });

    return () => {
      cancelAnimationFrame(rafId);
      if (observer) observer.disconnect();
      if (safetyTimer) clearTimeout(safetyTimer);
      main.removeEventListener("scroll", handleScroll);
    };
  }, [storageKey]);
}
