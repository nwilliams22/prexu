import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";

const checkMock = vi.fn();
vi.mock("@tauri-apps/plugin-updater", () => ({ check: () => checkMock() }));
vi.mock("../services/logger", () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn(), trace: vi.fn() },
}));

import {
  useAutoUpdate,
  __resetAutoUpdateStoreForTests,
  INITIAL_CHECK_DELAY_MS,
  CHECK_INTERVAL_MS,
} from "./useAutoUpdate";

type ProgressEvent = { event: string; data?: Record<string, number> };

/** An update whose download is driven by the test. */
function controllableUpdate() {
  let emit: (e: ProgressEvent) => void = () => {};
  let finish: (err?: Error) => void = () => {};
  const update = {
    version: "9.9.9",
    downloadAndInstall: vi.fn(
      (onEvent: (e: ProgressEvent) => void) =>
        new Promise<void>((resolve, reject) => {
          emit = onEvent;
          finish = (err) => (err ? reject(err) : resolve());
        }),
    ),
  };
  return { update, emit: (e: ProgressEvent) => emit(e), finish: (err?: Error) => finish(err) };
}

async function flush() {
  // Let the dynamic import and check() promise chain settle.
  for (let i = 0; i < 5; i++) await Promise.resolve();
}

describe("useAutoUpdate shared store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    checkMock.mockReset();
    __resetAutoUpdateStoreForTests();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  });

  afterEach(() => {
    __resetAutoUpdateStoreForTests();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.useRealTimers();
  });

  it("runs one check per interval no matter how many callers are mounted", async () => {
    checkMock.mockResolvedValue(null);
    // App, BottomNav and UpdateNotification all mount the hook.
    renderHook(() => useAutoUpdate());
    renderHook(() => useAutoUpdate());
    renderHook(() => useAutoUpdate());

    await act(async () => {
      vi.advanceTimersByTime(INITIAL_CHECK_DELAY_MS);
      await flush();
    });
    expect(checkMock).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(CHECK_INTERVAL_MS);
      await flush();
    });
    expect(checkMock).toHaveBeenCalledTimes(2);
  });

  it("shows an install started from one caller in every other caller", async () => {
    const { update, emit, finish } = controllableUpdate();
    checkMock.mockResolvedValue(update);
    const app = renderHook(() => useAutoUpdate());
    const sidebar = renderHook(() => useAutoUpdate());

    await act(async () => {
      vi.advanceTimersByTime(INITIAL_CHECK_DELAY_MS);
      await flush();
    });
    expect(app.result.current.updateAvailable).toBe(true);
    expect(app.result.current.updateVersion).toBe("9.9.9");

    let installPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      installPromise = sidebar.result.current.installUpdate();
      await flush();
    });
    expect(app.result.current.installing).toBe(true);
    expect(app.result.current.downloadProgress).toBe(0);

    act(() => {
      emit({ event: "Started", data: { contentLength: 200 } });
      emit({ event: "Progress", data: { chunkLength: 50 } });
    });
    expect(app.result.current.downloadProgress).toBe(25);
    expect(sidebar.result.current.downloadProgress).toBe(25);

    // A second click (or the other caller) does not start a second download.
    await act(async () => {
      await app.result.current.installUpdate();
    });
    expect(update.downloadAndInstall).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish();
      await installPromise;
    });
  });

  it("clears the installing state when the install fails", async () => {
    const { update, finish } = controllableUpdate();
    checkMock.mockResolvedValue(update);
    const app = renderHook(() => useAutoUpdate());

    await act(async () => {
      vi.advanceTimersByTime(INITIAL_CHECK_DELAY_MS);
      await flush();
    });
    let installPromise: Promise<void> = Promise.resolve();
    await act(async () => {
      installPromise = app.result.current.installUpdate();
      await flush();
    });
    expect(app.result.current.installing).toBe(true);

    await act(async () => {
      finish(new Error("signature mismatch"));
      await installPromise;
    });
    expect(app.result.current.installing).toBe(false);
    expect(app.result.current.downloadProgress).toBeNull();
  });

  it("stops checking once every caller has unmounted", async () => {
    checkMock.mockResolvedValue(null);
    const a = renderHook(() => useAutoUpdate());
    a.unmount();
    await act(async () => {
      vi.advanceTimersByTime(INITIAL_CHECK_DELAY_MS + CHECK_INTERVAL_MS);
      await flush();
    });
    expect(checkMock).not.toHaveBeenCalled();
  });

  it("never checks outside the Tauri runtime", async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    renderHook(() => useAutoUpdate());
    await act(async () => {
      vi.advanceTimersByTime(INITIAL_CHECK_DELAY_MS);
      await flush();
    });
    expect(checkMock).not.toHaveBeenCalled();
  });
});
