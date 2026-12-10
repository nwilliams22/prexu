/**
 * Intersection Observer-based lazy image loading with blur-up support.
 * Shows a tiny blurred placeholder that transitions to the full image.
 *
 * A shared IntersectionObserver is maintained per rootMargin string at
 * module level so all consumers share a single IO instance rather than
 * each card creating its own. Callbacks are keyed by element and cleaned
 * up automatically on unmount.
 *
 * Being near the viewport no longer starts the load by itself (BAD-707): the
 * card asks the poster load scheduler for a slot, which holds starts during a
 * fast scroll and serves the cards closest to the viewport first. A card that
 * unmounts while waiting never requests anything; one that unmounts while
 * loading has its <img> sources cleared so WebKit can drop the request.
 */

import { useState, useEffect, useRef, useCallback } from "react";
import { getPosterLoadScheduler, type PosterLoadHandle } from "../services/poster-load-scheduler";

interface UseLazyImageResult {
  /** Ref to attach to the image container element */
  containerRef: React.RefObject<HTMLDivElement | null>;
  /** Ref to attach to the full-resolution <img> element */
  imgRef: React.RefObject<HTMLImageElement | null>;
  /** Whether the image should be loaded (in or near viewport) */
  shouldLoad: boolean;
  /** Whether the image has finished loading */
  isLoaded: boolean;
  /** Whether the image failed to load */
  hasError: boolean;
  /** Whether the blur-up placeholder has loaded */
  placeholderLoaded: boolean;
  /** Call when the image's onLoad fires */
  onLoad: () => void;
  /** Call when the image's onError fires */
  onError: () => void;
  /** Call when the placeholder image's onLoad fires */
  onPlaceholderLoad: () => void;
}

// ---------------------------------------------------------------------------
// Shared observer pool — one IntersectionObserver per distinct rootMargin.
// Callbacks are keyed by element so each consumer handles its own entry.
// ---------------------------------------------------------------------------

interface SharedObserverEntry {
  observer: IntersectionObserver;
  callbacks: Map<Element, (isIntersecting: boolean) => void>;
}

const sharedObservers = new Map<string, SharedObserverEntry>();

/**
 * Clears the shared-observer pool. Call only from tests — production code
 * has no reason to reset module-level state.
 * @internal
 */
export function _resetSharedObserversForTesting(): void {
  for (const { observer } of sharedObservers.values()) {
    observer.disconnect();
  }
  sharedObservers.clear();
}

function getSharedObserver(rootMargin: string): SharedObserverEntry {
  let entry = sharedObservers.get(rootMargin);
  if (!entry) {
    const callbacks = new Map<Element, (isIntersecting: boolean) => void>();
    const observer = new IntersectionObserver(
      (ioEntries) => {
        // Entering AND leaving the margin both matter now: a card that left
        // before it was granted a slot must not take one.
        for (const ioEntry of ioEntries) {
          callbacks.get(ioEntry.target)?.(ioEntry.isIntersecting);
        }
      },
      { rootMargin },
    );
    entry = { observer, callbacks };
    sharedObservers.set(rootMargin, entry);
  }
  return entry;
}

function registerElement(
  rootMargin: string,
  el: Element,
  cb: (isIntersecting: boolean) => void,
): void {
  const { observer, callbacks } = getSharedObserver(rootMargin);
  callbacks.set(el, cb);
  observer.observe(el);
}

function unregisterElement(rootMargin: string, el: Element): void {
  const entry = sharedObservers.get(rootMargin);
  if (!entry) return;
  entry.observer.unobserve(el);
  entry.callbacks.delete(el);
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useLazyImage(rootMargin = "200px"): UseLazyImageResult {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [shouldLoad, setShouldLoad] = useState(false);
  const [isLoaded, setIsLoaded] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [placeholderLoaded, setPlaceholderLoaded] = useState(false);
  const handleRef = useRef<PosterLoadHandle | null>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    let granted = false;
    let settled = false;
    const handle = getPosterLoadScheduler().request(el, () => {
      granted = true;
      // Near-viewport tracking only decides when to start.
      unregisterElement(rootMargin, el);
      setShouldLoad(true);
    });
    const finish = () => {
      settled = true;
      handle.release();
    };
    handleRef.current = { setNear: handle.setNear, release: finish, cancel: handle.cancel };
    registerElement(rootMargin, el, (isIntersecting) => handle.setNear(isIntersecting));

    return () => {
      unregisterElement(rootMargin, el);
      handle.cancel();
      handleRef.current = null;
      if (granted && !settled) {
        // Unmounted mid-load (scrolled past). The detached container still
        // holds its <img> nodes; clearing their sources releases WebKit's
        // request instead of leaving it queued ahead of visible cards.
        for (const img of el.querySelectorAll("img")) {
          if (img.complete) continue;
          img.removeAttribute("srcset");
          img.removeAttribute("src");
        }
      }
    };
  }, [rootMargin]);

  // Free the slot once the image resolves either way.
  useEffect(() => {
    if (isLoaded || hasError) handleRef.current?.release();
  }, [isLoaded, hasError]);

  // After shouldLoad flips true the <img> is rendered and its src is set.
  // If the image is already in the browser cache the browser fires the load
  // event synchronously during element creation — before React commits the
  // element and attaches the onLoad prop — so the swap never happens.
  // After each render where shouldLoad is true we check img.complete and
  // trigger the resolved state ourselves to handle that race.
  useEffect(() => {
    if (!shouldLoad) return;
    const img = imgRef.current;
    // Granted but nothing to fetch (no <img>, or no source): no load or error
    // event will ever come, so hand the slot back now.
    if (!img || (!img.getAttribute("src") && !img.getAttribute("srcset"))) {
      handleRef.current?.release();
      return;
    }
    if (img.complete) {
      if (img.naturalWidth > 0) {
        setIsLoaded(true);
      } else {
        setHasError(true);
      }
    }
  });

  // Release the slot in the event itself, not a render later, so the next
  // waiting card starts as soon as a connection is free.
  const onLoad = useCallback(() => {
    handleRef.current?.release();
    setIsLoaded(true);
  }, []);
  const onError = useCallback(() => {
    handleRef.current?.release();
    setHasError(true);
  }, []);
  const onPlaceholderLoad = useCallback(() => setPlaceholderLoaded(true), []);

  return {
    containerRef,
    imgRef,
    shouldLoad,
    isLoaded,
    hasError,
    placeholderLoaded,
    onLoad,
    onError,
    onPlaceholderLoad,
  };
}
