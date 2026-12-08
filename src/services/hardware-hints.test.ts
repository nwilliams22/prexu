import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { getHardwareHints, resetHardwareHintsCacheForTests } from "./hardware-hints";

const sample = {
  platform: "linux",
  totalMemoryMb: 31952,
  logicalCores: 16,
  gpuAccelerated: false,
  gpuRenderer: "llvmpipe (LLVM 19.1.7, 256 bits)",
  reduceMotion: null,
  elapsedMs: 4.2,
};

beforeEach(() => {
  invoke.mockReset();
  resetHardwareHintsCacheForTests();
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
});

describe("getHardwareHints", () => {
  it("returns the parsed native payload, keeping unknown fields as null", async () => {
    invoke.mockResolvedValue(sample);
    await expect(getHardwareHints()).resolves.toEqual(sample);
    expect(invoke).toHaveBeenCalledWith("get_hardware_hints");
  });

  it("memoizes until refresh is requested", async () => {
    invoke.mockResolvedValue(sample);
    await getHardwareHints();
    await getHardwareHints();
    expect(invoke).toHaveBeenCalledTimes(1);
    await getHardwareHints({ refresh: true });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("returns null and retries later when the command fails", async () => {
    invoke.mockRejectedValueOnce(new Error("boom")).mockResolvedValue(sample);
    await expect(getHardwareHints()).resolves.toBeNull();
    await expect(getHardwareHints()).resolves.toEqual(sample);
  });

  it("rejects a malformed payload", async () => {
    invoke.mockResolvedValue({ ...sample, logicalCores: "16" });
    await expect(getHardwareHints()).resolves.toBeNull();
  });

  it("returns null outside the desktop runtime without invoking", async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    await expect(getHardwareHints()).resolves.toBeNull();
    expect(invoke).not.toHaveBeenCalled();
  });
});
