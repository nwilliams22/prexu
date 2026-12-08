import { renderHook, act, waitFor } from "@testing-library/react";
import { createElement, useEffect, type ReactNode } from "react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { clearSavedScrollPositions, useScrollRestoration } from "./useScrollRestoration";

function wrapper(path: string) {
  return ({ children }: { children: ReactNode }) =>
    createElement(MemoryRouter, { initialEntries: [path] }, children);
}

/**
 * The hook's initial restore attempt runs inside `requestAnimationFrame`.
 * Real rAF in jsdom is timer-backed and not synchronously flushable within
 * `act()` — a manual, synchronously-flushable queue matches the pattern
 * already used for Dashboard/VirtualizedLibraryGrid's rAF-based staging.
 */
let rafQueue: FrameRequestCallback[] = [];
function flushRaf() {
  const queue = rafQueue;
  rafQueue = [];
  for (const cb of queue) cb(0);
}

describe("useScrollRestoration", () => {
  let main: HTMLElement;

  beforeEach(() => {
    sessionStorage.clear();
    document.body.innerHTML = "";
    main = document.createElement("main");
    document.body.appendChild(main);

    rafQueue = [];
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((cb: FrameRequestCallback) => {
        rafQueue.push(cb);
        return rafQueue.length;
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("restores the saved scroll position once the container is tall enough", () => {
    sessionStorage.setItem("prexu_scroll_/library/1", "500");
    Object.defineProperty(main, "scrollHeight", { value: 1000, configurable: true });

    renderHook(() => useScrollRestoration(), { wrapper: wrapper("/library/1") });

    act(() => flushRaf());

    expect(main.scrollTop).toBe(500);
  });

  it("calls onRestore with the restored offset the moment it lands (prexu-5f12)", () => {
    sessionStorage.setItem("prexu_scroll_/library/1", "500");
    Object.defineProperty(main, "scrollHeight", { value: 1000, configurable: true });

    const onRestore = vi.fn();
    renderHook(() => useScrollRestoration({ onRestore }), {
      wrapper: wrapper("/library/1"),
    });

    expect(onRestore).not.toHaveBeenCalled();

    act(() => flushRaf());

    expect(onRestore).toHaveBeenCalledTimes(1);
    expect(onRestore).toHaveBeenCalledWith({ restoredTo: 500 });
  });

  it("does not call onRestore when there is nothing to restore (fresh section, no saved offset)", () => {
    Object.defineProperty(main, "scrollHeight", { value: 1000, configurable: true });

    const onRestore = vi.fn();
    renderHook(() => useScrollRestoration({ onRestore }), {
      wrapper: wrapper("/library/1"),
    });

    act(() => flushRaf());

    expect(onRestore).not.toHaveBeenCalled();
    expect(main.scrollTop).toBe(0);
  });

  it("does not call onRestore yet when the container isn't tall enough on the first attempt", () => {
    sessionStorage.setItem("prexu_scroll_/library/1", "500");
    // Not tall enough yet — matches a POP mount whose sparse store hasn't
    // populated (and therefore hasn't grown the virtualized grid) at the
    // moment of the first restore attempt.
    Object.defineProperty(main, "scrollHeight", { value: 100, configurable: true });

    const onRestore = vi.fn();
    renderHook(() => useScrollRestoration({ onRestore }), {
      wrapper: wrapper("/library/1"),
    });

    act(() => flushRaf());

    expect(onRestore).not.toHaveBeenCalled();
    expect(main.scrollTop).toBe(0);
  });

  it("works exactly as before when no options are passed (backward compatible)", () => {
    sessionStorage.setItem("prexu_scroll_/library/1", "500");
    Object.defineProperty(main, "scrollHeight", { value: 1000, configurable: true });

    expect(() => {
      renderHook(() => useScrollRestoration(), { wrapper: wrapper("/library/1") });
      act(() => flushRaf());
    }).not.toThrow();

    expect(main.scrollTop).toBe(500);
  });

  // W8 (prexu-pd1x.8): the SAVE half of the contract — the useLayoutEffect
  // cleanup persists the live scroll position (tracked on scroll events) to
  // sessionStorage under the pathname key when the hook unmounts.
  it("saves the current scroll position to sessionStorage on unmount, keyed by pathname", () => {
    Object.defineProperty(main, "scrollHeight", { value: 2000, configurable: true });

    const { unmount } = renderHook(() => useScrollRestoration(), {
      wrapper: wrapper("/library/1"),
    });
    act(() => flushRaf());

    // User scrolls; the hook tracks it in a ref via the scroll listener.
    main.scrollTop = 750;
    act(() => {
      main.dispatchEvent(new Event("scroll"));
    });

    unmount(); // useLayoutEffect cleanup runs before the DOM is torn down

    expect(JSON.parse(sessionStorage.getItem("prexu_scroll_/library/1")!)).toEqual({ top: 750 });
  });

  it("saves and restores each pathname independently (no cross-key bleed)", () => {
    Object.defineProperty(main, "scrollHeight", { value: 2000, configurable: true });

    // Session A on /library/1 scrolls to 300, then leaves.
    const a = renderHook(() => useScrollRestoration(), { wrapper: wrapper("/library/1") });
    act(() => flushRaf());
    main.scrollTop = 300;
    act(() => main.dispatchEvent(new Event("scroll")));
    a.unmount();

    // Session B lands on /library/2, which has its own saved offset.
    sessionStorage.setItem("prexu_scroll_/library/2", "800");
    main.scrollTop = 0;
    renderHook(() => useScrollRestoration(), { wrapper: wrapper("/library/2") });
    act(() => flushRaf());

    expect(JSON.parse(sessionStorage.getItem("prexu_scroll_/library/1")!)).toEqual({ top: 300 });
    expect(main.scrollTop).toBe(800); // /library/2's value, not /library/1's
  });

  // The restore waits for async content: the container is too short on the first
  // rAF, then API data lands (a DOM mutation grows scrollHeight) and the
  // MutationObserver drives the restore.
  it("restores once async content grows the container past the target (MutationObserver path)", async () => {
    sessionStorage.setItem("prexu_scroll_/library/1", "500");
    Object.defineProperty(main, "scrollHeight", { value: 100, configurable: true });

    const onRestore = vi.fn();
    renderHook(() => useScrollRestoration({ onRestore }), { wrapper: wrapper("/library/1") });

    act(() => flushRaf());
    expect(main.scrollTop).toBe(0); // too short — deferred to the observer

    // Async data renders: the container grows and the DOM mutates.
    Object.defineProperty(main, "scrollHeight", { value: 1000, configurable: true });
    await act(async () => {
      main.appendChild(document.createElement("div"));
    });

    await waitFor(() => expect(main.scrollTop).toBe(500));
    expect(onRestore).toHaveBeenCalledWith({ restoredTo: 500 });
  });

  // Safety timer fallback: if the container never grows past the saved offset,
  // the MutationObserver will fire mutations forever. After 5000ms, the hook
  // forces a final restore attempt (even if scrollHeight is still too short),
  // then disconnects the observer to prevent observer/callback loops.
  it("fires the 5s safety timer to restore (or at least disconnect) when content never grows (fake timers path)", () => {
    vi.useFakeTimers();
    try {
      sessionStorage.setItem("prexu_scroll_/library/1", "500");
      // Container stays short; MutationObserver will keep firing.
      Object.defineProperty(main, "scrollHeight", { value: 100, configurable: true });

      // Spy on MutationObserver.prototype.disconnect to detect when the observer
      // is disconnected by the safety timer.
      const disconnectSpy = vi.spyOn(MutationObserver.prototype, "disconnect");

      const onRestore = vi.fn();
      renderHook(() => useScrollRestoration({ onRestore }), { wrapper: wrapper("/library/1") });

      act(() => flushRaf());
      expect(onRestore).not.toHaveBeenCalled();
      expect(main.scrollTop).toBe(0); // still too short
      expect(disconnectSpy).not.toHaveBeenCalled(); // Observer not yet disconnected

      // Advance to 5000ms; safety timer fires, attempts restore, disconnects observer.
      act(() => {
        vi.advanceTimersByTime(5000);
      });

      // The safety timer should have fired and disconnected the observer.
      expect(disconnectSpy).toHaveBeenCalled();
      // The restore attempt will have been made but since scrollHeight is still
      // 100 < 500, scrollTop stays 0.
      expect(main.scrollTop).toBe(0); // still can't restore; too short
      expect(onRestore).not.toHaveBeenCalled(); // onRestore only fires if scrollHeight >= targetScroll
    } finally {
      vi.useRealTimers();
    }
  });

  function pushWrapper(from: string, to: string) {
    // Render at `from`, then navigate (PUSH) to `to` before mounting the hook.
    return ({ children }: { children: ReactNode }) =>
      createElement(
        MemoryRouter,
        { initialEntries: [from] },
        createElement(PushTo, { to }, children),
      );
  }

  it("fresh entry (PUSH) starts at the top and discards the saved position (BAD-638)", async () => {
    Object.defineProperty(main, "scrollHeight", { value: 2000, configurable: true });
    sessionStorage.setItem("prexu_scroll_/library/1", JSON.stringify({ top: 600 }));
    main.scrollTop = 450; // shared <main> still scrolled from the previous page

    renderHook(() => useScrollRestoration(), { wrapper: pushWrapper("/", "/library/1") });
    await waitFor(() => expect(sessionStorage.getItem("prexu_scroll_/library/1")).toBeNull());
    act(() => flushRaf());

    expect(main.scrollTop).toBe(0);
    expect(sessionStorage.getItem("prexu_scroll_/library/1")).toBeNull();
  });

  it("Back (POP) restores by item anchor when the page supplies one, not the pixel offset", () => {
    Object.defineProperty(main, "scrollHeight", { value: 5000, configurable: true });
    sessionStorage.setItem(
      "prexu_scroll_/library/1",
      JSON.stringify({ top: 3000, anchor: { index: 42, offset: -10, key: "rk42" } }),
    );
    const restore = vi.fn(() => true);
    const onRestore = vi.fn();

    renderHook(
      () => useScrollRestoration({ anchor: { capture: () => null, restore }, onRestore }),
      { wrapper: wrapper("/library/1") },
    );
    act(() => flushRaf());

    expect(restore).toHaveBeenCalledWith({ index: 42, offset: -10, key: "rk42" });
    expect(main.scrollTop).toBe(0); // the pixel offset was not applied
    expect(onRestore).toHaveBeenCalledWith({
      restoredTo: 42,
      anchor: { index: 42, offset: -10, key: "rk42" },
    });
  });

  it("retries the anchor restore until the page reports it is ready", async () => {
    sessionStorage.setItem("prexu_scroll_/library/1", JSON.stringify({ top: 900, anchor: { index: 7 } }));
    let ready = false;
    const restore = vi.fn(() => ready);

    renderHook(() => useScrollRestoration({ anchor: { capture: () => null, restore } }), {
      wrapper: wrapper("/library/1"),
    });
    act(() => flushRaf());
    expect(restore).toHaveBeenCalledTimes(1);

    ready = true;
    main.appendChild(document.createElement("div"));
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
  });

  it("saves the page's anchor alongside the pixel offset on unmount", () => {
    const capture = vi.fn(() => ({ index: 30, offset: -5, key: "rk30" }));
    const hook = renderHook(
      () => useScrollRestoration({ anchor: { capture, restore: () => true } }),
      { wrapper: wrapper("/library/1") },
    );
    act(() => flushRaf());
    main.scrollTop = 1234;
    act(() => main.dispatchEvent(new Event("scroll")));
    hook.unmount();

    expect(JSON.parse(sessionStorage.getItem("prexu_scroll_/library/1")!)).toEqual({
      top: 1234,
      anchor: { index: 30, offset: -5, key: "rk30" },
    });
  });

  it("leaving before a pending restore lands keeps the saved position (StrictMode remount)", () => {
    const saved = JSON.stringify({ top: 900, anchor: { index: 12, offset: -4 } });
    sessionStorage.setItem("prexu_scroll_/library/1", saved);
    const hook = renderHook(
      () => useScrollRestoration({ anchor: { capture: () => null, restore: () => false } }),
      { wrapper: wrapper("/library/1") },
    );
    hook.unmount(); // restore never landed; scrollTop is still 0

    expect(sessionStorage.getItem("prexu_scroll_/library/1")).toBe(saved);
  });

  it("clearSavedScrollPositions drops only scroll keys (app launch starts at the top)", () => {
    sessionStorage.setItem("prexu_scroll_/library/1", "500");
    sessionStorage.setItem("prexu_scroll_/", "20");
    sessionStorage.setItem("other_key", "keep");

    clearSavedScrollPositions();

    expect(sessionStorage.getItem("prexu_scroll_/library/1")).toBeNull();
    expect(sessionStorage.getItem("prexu_scroll_/")).toBeNull();
    expect(sessionStorage.getItem("other_key")).toBe("keep");
  });
});

function PushTo({ to, children }: { to: string; children: ReactNode }) {
  const navigate = useNavigate();
  const { pathname } = useLocation();
  useEffect(() => {
    if (pathname !== to) navigate(to);
  }, [navigate, pathname, to]);
  return pathname === to ? children : null;
}
