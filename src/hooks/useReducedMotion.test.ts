import { renderHook, act } from "@testing-library/react";
import { useReducedMotion } from "./useReducedMotion";
import { resetVisualEffectsForTests, setEffectsLevel } from "./useVisualEffects";

function mockMatchMedia(matches: boolean, onListen?: (h: (e: { matches: boolean }) => void) => void) {
  vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
    matches,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn((_event: string, handler: EventListenerOrEventListenerObject) => {
      onListen?.(handler as unknown as (e: { matches: boolean }) => void);
    }),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

describe("useReducedMotion", () => {
  beforeEach(() => {
    localStorage.clear();
    resetVisualEffectsForTests();
  });
  afterEach(() => resetVisualEffectsForTests());

  it("returns false when reduced motion is not preferred", () => {
    mockMatchMedia(false);
    const { result } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(false);
  });

  it("returns true under Auto when the OS prefers reduced motion", () => {
    mockMatchMedia(true);
    const { result } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(true);
  });

  it("responds to changes in the OS setting", () => {
    let changeHandler: ((e: { matches: boolean }) => void) | null = null;
    mockMatchMedia(false, (h) => { changeHandler = h; });
    const { result } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(false);
    act(() => changeHandler?.({ matches: true }));
    expect(result.current).toBe(true);
  });

  it("follows a manual Reduced choice", () => {
    mockMatchMedia(false);
    const { result } = renderHook(() => useReducedMotion());
    act(() => setEffectsLevel("reduced"));
    expect(result.current).toBe(true);
  });

  it("queries the correct media string", () => {
    mockMatchMedia(false);
    renderHook(() => useReducedMotion());
    expect(window.matchMedia).toHaveBeenCalledWith("(prefers-reduced-motion: reduce)");
  });
});
