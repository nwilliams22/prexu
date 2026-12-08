import {
  AUTO_THRESHOLDS,
  DEFAULT_STORED_EFFECTS,
  EFFECTS_STORAGE_KEY,
  applyChoppinessVerdict,
  applyEffectsToDocument,
  chooseLevel,
  chooseSwitch,
  guessAutoLevel,
  loadStoredEffects,
  resolveEffects,
  saveStoredEffects,
  shouldMonitorChoppiness,
  type StoredEffects,
} from "./visual-effects";

const hints = (over: Partial<{ totalMemoryMb: number | null; logicalCores: number | null; gpuAccelerated: boolean | null }> = {}) => ({
  totalMemoryMb: 16384,
  logicalCores: 8,
  gpuAccelerated: true,
  ...over,
});

describe("guessAutoLevel (first guess)", () => {
  it("is Full at the BAD-639 low-end profile (4 cores, 8 GB shared, integrated graphics)", () => {
    // An 8 GB machine with an iGPU carve-out reports ~7.6 GiB.
    expect(guessAutoLevel({ hints: hints({ logicalCores: 4, totalMemoryMb: 7800 }) })).toEqual({
      level: "full",
      reasons: [],
    });
  });

  it("is Reduced on software rendering, regardless of cores and memory", () => {
    expect(guessAutoLevel({ hints: hints({ gpuAccelerated: false }) })).toEqual({
      level: "reduced",
      reasons: ["software-rendering"],
    });
  });

  it("is Reduced below the core and memory thresholds", () => {
    expect(guessAutoLevel({ hints: hints({ logicalCores: AUTO_THRESHOLDS.minLogicalCores - 1 }) }).level).toBe("reduced");
    expect(guessAutoLevel({ hints: hints({ totalMemoryMb: 4096 }) }).reasons).toEqual(["low-memory"]);
  });

  it("falls back to navigator.hardwareConcurrency when native cores are unknown", () => {
    expect(guessAutoLevel({ hints: hints({ logicalCores: null }), hardwareConcurrency: 2 }).reasons).toEqual(["few-cores"]);
    expect(guessAutoLevel({ hints: null, hardwareConcurrency: 2 }).level).toBe("reduced");
  });

  it("never counts unknown hints against the machine", () => {
    expect(
      guessAutoLevel({ hints: hints({ logicalCores: null, totalMemoryMb: null, gpuAccelerated: null }) }).level,
    ).toBe("full");
    expect(guessAutoLevel({ hints: null }).level).toBe("full");
  });
});

describe("resolveEffects", () => {
  const reduced = { level: "reduced" as const, reasons: ["few-cores"] };
  const full = { level: "full" as const, reasons: [] };

  it("Auto follows the first guess", () => {
    expect(resolveEffects({ stored: DEFAULT_STORED_EFFECTS, guess: reduced, osReduceMotion: false }).switches).toEqual({
      animations: false,
      blur: false,
      backdrops: false,
    });
    expect(resolveEffects({ stored: DEFAULT_STORED_EFFECTS, guess: full, osReduceMotion: false }).base).toBe("full");
  });

  it("Auto starts from the remembered guess before hints arrive", () => {
    const stored = { ...DEFAULT_STORED_EFFECTS, lastGuess: "reduced" as const };
    expect(resolveEffects({ stored, guess: null, osReduceMotion: false }).base).toBe("reduced");
  });

  it("Auto respects the OS reduce-motion setting (animations and moving backdrops off)", () => {
    expect(resolveEffects({ stored: DEFAULT_STORED_EFFECTS, guess: full, osReduceMotion: true }).switches).toEqual({
      animations: false,
      blur: true,
      backdrops: false,
    });
  });

  it("an Auto choppiness correction stays Reduced even when the guess says Full", () => {
    const stored = applyChoppinessVerdict(DEFAULT_STORED_EFFECTS);
    expect(resolveEffects({ stored, guess: full, osReduceMotion: false }).base).toBe("reduced");
  });

  it("per-switch choices apply on top of the level", () => {
    const stored = chooseSwitch(chooseLevel(DEFAULT_STORED_EFFECTS, "reduced"), "blur", true);
    expect(resolveEffects({ stored, guess: full, osReduceMotion: false }).switches).toEqual({
      animations: false,
      blur: true,
      backdrops: false,
    });
  });
});

describe("manual choice is never overridden", () => {
  const full = { level: "full" as const, reasons: [] };
  const reduced = { level: "reduced" as const, reasons: ["software-rendering"] };

  it.each(["full", "reduced", "auto"] as const)("choosing %s stops the monitor and ignores a later verdict", (level) => {
    const stored = chooseLevel(DEFAULT_STORED_EFFECTS, level);
    const resolved = resolveEffects({ stored, guess: full, osReduceMotion: false });
    expect(shouldMonitorChoppiness(stored, resolved)).toBe(false);
    expect(applyChoppinessVerdict(stored)).toBe(stored);
  });

  it("a manual Full is not changed by a Reduced guess or the OS reduce-motion setting", () => {
    const stored = chooseLevel(DEFAULT_STORED_EFFECTS, "full");
    expect(resolveEffects({ stored, guess: reduced, osReduceMotion: true }).switches).toEqual({
      animations: true,
      blur: true,
      backdrops: true,
    });
  });

  it("a manual switch choice blocks the verdict too", () => {
    const stored = chooseSwitch(DEFAULT_STORED_EFFECTS, "animations", true);
    expect(applyChoppinessVerdict(stored)).toBe(stored);
  });

  it("monitors only untouched Auto on Full", () => {
    const resolvedFull = resolveEffects({ stored: DEFAULT_STORED_EFFECTS, guess: full, osReduceMotion: false });
    expect(shouldMonitorChoppiness(DEFAULT_STORED_EFFECTS, resolvedFull)).toBe(true);
    const resolvedReduced = resolveEffects({ stored: DEFAULT_STORED_EFFECTS, guess: reduced, osReduceMotion: false });
    expect(shouldMonitorChoppiness(DEFAULT_STORED_EFFECTS, resolvedReduced)).toBe(false);
  });
});

describe("persistence", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips, including an Auto correction across restarts", () => {
    const stored: StoredEffects = { ...applyChoppinessVerdict(DEFAULT_STORED_EFFECTS), noticeShown: true };
    saveStoredEffects(stored);
    expect(loadStoredEffects()).toEqual(stored);
  });

  it("falls back to defaults on garbage", () => {
    localStorage.setItem(EFFECTS_STORAGE_KEY, "{not json");
    expect(loadStoredEffects()).toEqual(DEFAULT_STORED_EFFECTS);
    localStorage.setItem(EFFECTS_STORAGE_KEY, JSON.stringify({ level: "turbo", userChose: "yes" }));
    expect(loadStoredEffects()).toMatchObject({ level: "auto", userChose: false });
  });
});

describe("applyEffectsToDocument", () => {
  it("marks each switch that is off on the root", () => {
    const root = document.createElement("html");
    applyEffectsToDocument({ animations: false, blur: true, backdrops: false }, root);
    expect(root.getAttribute("data-fx-animations")).toBe("off");
    expect(root.hasAttribute("data-fx-blur")).toBe(false);
    expect(root.getAttribute("data-fx-backdrops")).toBe("off");
    applyEffectsToDocument({ animations: true, blur: true, backdrops: true }, root);
    expect(root.hasAttribute("data-fx-animations")).toBe(false);
  });
});
