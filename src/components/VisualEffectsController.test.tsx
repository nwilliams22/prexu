import { render, screen, act } from "@testing-library/react";
import VisualEffectsController, { EFFECTS_REDUCED_MESSAGE } from "./VisualEffectsController";
import ToastContainer from "./Toast";
import { ToastProvider, useToastState } from "../hooks/useToast";
import {
  getVisualEffectsState,
  resetVisualEffectsForTests,
  setEffectsLevel,
} from "../hooks/useVisualEffects";
import { loadStoredEffects } from "../services/visual-effects";
import type { HardwareHints } from "../services/hardware-hints";

const hintsMock = vi.hoisted(() => ({ value: null as HardwareHints | null }));
vi.mock("../services/hardware-hints", () => ({
  getHardwareHints: () => Promise.resolve(hintsMock.value),
}));

const FAST_MACHINE: HardwareHints = {
  platform: "linux",
  totalMemoryMb: 16384,
  logicalCores: 8,
  gpuAccelerated: true,
  gpuRenderer: "Test GPU",
  reduceMotion: false,
  elapsedMs: 1,
};

/** Fake clock + rAF driven by the test. */
let clock = 0;
let pendingFrame: FrameRequestCallback | null = null;

function Harness() {
  const toastState = useToastState();
  return (
    <ToastProvider value={toastState}>
      <ToastContainer />
      <VisualEffectsController />
    </ToastProvider>
  );
}

async function mount() {
  const utils = render(<Harness />);
  await act(async () => {}); // hints promise
  return utils;
}

/** Scroll for `ms` with one frame every `frameMs`. */
function scroll(ms: number, frameMs: number) {
  act(() => {
    for (let t = 0; t < ms; t += frameMs) {
      document.dispatchEvent(new Event("scroll"));
      clock += frameMs;
      const cb = pendingFrame;
      pendingFrame = null;
      cb?.(clock);
    }
  });
}

beforeEach(() => {
  localStorage.clear();
  resetVisualEffectsForTests();
  hintsMock.value = FAST_MACHINE;
  clock = 0;
  pendingFrame = null;
  vi.spyOn(performance, "now").mockImplementation(() => clock);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    pendingFrame = cb;
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", () => {
    pendingFrame = null;
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetVisualEffectsForTests();
  for (const n of ["animations", "blur", "backdrops"]) document.documentElement.removeAttribute(`data-fx-${n}`);
});

describe("VisualEffectsController", () => {
  it("first guess: Reduced on a software-rendered machine, Full on a fast one", async () => {
    hintsMock.value = { ...FAST_MACHINE, gpuAccelerated: false, gpuRenderer: "llvmpipe" };
    const { unmount } = await mount();
    expect(getVisualEffectsState().base).toBe("reduced");
    expect(document.documentElement.getAttribute("data-fx-blur")).toBe("off");
    expect(loadStoredEffects().lastGuess).toBe("reduced");
    unmount();

    resetVisualEffectsForTests();
    localStorage.clear();
    hintsMock.value = FAST_MACHINE;
    await mount();
    expect(getVisualEffectsState().base).toBe("full");
    expect(document.documentElement.hasAttribute("data-fx-blur")).toBe(false);
  });

  it("sustained choppiness switches Auto to Reduced once, with the one message, remembered across restarts", async () => {
    const { unmount } = await mount();
    clock += 6000; // past startup grace
    scroll(5000, 60);

    expect(getVisualEffectsState().switches).toEqual({ animations: false, blur: false, backdrops: false });
    expect(document.documentElement.getAttribute("data-fx-animations")).toBe("off");
    expect(screen.getAllByText(EFFECTS_REDUCED_MESSAGE)).toHaveLength(1);
    expect(loadStoredEffects()).toMatchObject({ autoReducedForChoppiness: true, noticeShown: true });

    // Restart: still Reduced, no second message, no monitor.
    unmount();
    resetVisualEffectsForTests();
    await mount();
    expect(getVisualEffectsState().base).toBe("reduced");
    expect(getVisualEffectsState().monitorChoppiness).toBe(false);
    clock += 6000;
    scroll(5000, 60);
    expect(screen.queryByText(EFFECTS_REDUCED_MESSAGE)).toBeNull();
  });

  it("a short spike does not switch", async () => {
    await mount();
    clock += 6000;
    scroll(2000, 16);
    scroll(1500, 70);
    scroll(4000, 16);
    expect(getVisualEffectsState().base).toBe("full");
    expect(screen.queryByText(EFFECTS_REDUCED_MESSAGE)).toBeNull();
  });

  it("a manual choice is never overridden and the message never shows", async () => {
    await mount();
    act(() => setEffectsLevel("full"));
    clock += 6000;
    scroll(8000, 80);
    expect(getVisualEffectsState().switches).toEqual({ animations: true, blur: true, backdrops: true });
    expect(screen.queryByText(EFFECTS_REDUCED_MESSAGE)).toBeNull();
    expect(loadStoredEffects()).toMatchObject({ level: "full", userChose: true, autoReducedForChoppiness: false });

    // Choosing Auto again is also a choice: still no automatic switch.
    act(() => setEffectsLevel("auto"));
    scroll(8000, 80);
    expect(getVisualEffectsState().base).toBe("full");
    expect(screen.queryByText(EFFECTS_REDUCED_MESSAGE)).toBeNull();
  });
});
