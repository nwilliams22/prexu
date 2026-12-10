import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act, waitFor, screen, fireEvent } from "@testing-library/react";

const mockLoadArtwork = vi.fn().mockResolvedValue(undefined);
const mockDeleteArtwork = vi.fn().mockResolvedValue(undefined);
vi.mock("../services/download-artwork", () => ({
  pruneDownloadArtwork: vi.fn().mockResolvedValue(undefined),
  artworkKey: (item: { serverUri: string; ratingKey: string }) => JSON.stringify([item.serverUri, item.ratingKey]),
  loadDownloadArtwork: (...args: unknown[]) => mockLoadArtwork(...args),
  deleteDownloadArtwork: (...args: unknown[]) => mockDeleteArtwork(...args),
}));

const mockStorage = vi.fn().mockResolvedValue({ usedBytes: 0, freeBytes: 1e12 });
const mockStartDownload = vi.fn();
const mockCancelDownload = vi.fn().mockResolvedValue(undefined);
const mockDeleteDownload = vi.fn().mockResolvedValue(undefined);
const mockSaveDownloadItems = vi.fn().mockResolvedValue(undefined);
const mockGetDownloadItems = vi.fn().mockResolvedValue([]);

vi.mock("../services/downloads", () => ({
  getDownloadStorage: (...args: unknown[]) => mockStorage(...args),
  controlDownloadQueue: vi.fn().mockResolvedValue(undefined),
  startDownload: (...args: unknown[]) => mockStartDownload(...args),
  cancelDownload: (...args: unknown[]) => mockCancelDownload(...args),
  deleteDownload: (...args: unknown[]) => mockDeleteDownload(...args),
}));

vi.mock("../services/storage", () => ({
  getDownloadItems: (...args: unknown[]) => mockGetDownloadItems(...args),
  saveDownloadItems: (...args: unknown[]) => mockSaveDownloadItems(...args),
}));

// Progress listener path requires the Tauri runtime marker; the queue
// processor and persistence logic under test do not, so leave it unset
// except in the "download-progress event toasts" describe block below.
const { eventHandlers } = vi.hoisted(() => {
  const handlers: Record<string, ((evt: { payload: unknown }) => void)[]> = {};
  return { eventHandlers: handlers };
});

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(
    async (name: string, handler: (evt: { payload: unknown }) => void) => {
      if (!eventHandlers[name]) eventHandlers[name] = [];
      eventHandlers[name].push(handler);
      return () => {
        const list = eventHandlers[name] ?? [];
        const idx = list.indexOf(handler);
        if (idx >= 0) list.splice(idx, 1);
      };
    },
  ),
}));

import { useDownloadsState } from "./useDownloads";
import type { DownloadItem } from "../types/downloads";

const SERVER = { uri: "https://server.example:32400", accessToken: "tok" };

function makeItem(ratingKey: string): DownloadItem {
  return {
    ratingKey,
    title: `Item ${ratingKey}`,
    subtitle: "2026",
    type: "movie",
    thumb: "/thumb",
    partKey: `/library/parts/${ratingKey}/file.mp4`,
    fileName: `${ratingKey}.mp4`,
    fileSize: 1000,
    serverUri: SERVER.uri,
    status: "queued",
    bytesDownloaded: 0,
  };
}

const mockToast = vi.fn();

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); };
  localStorage.clear();
  mockStorage.mockReset().mockResolvedValue({ usedBytes: 0, freeBytes: 1e12 });
  mockLoadArtwork.mockReset().mockResolvedValue(undefined);
  mockDeleteArtwork.mockClear();
  mockStartDownload.mockReset();
  mockSaveDownloadItems.mockClear();
  mockGetDownloadItems.mockResolvedValue([]);
  mockToast.mockClear();
});

afterEach(() => {
  vi.useRealTimers();
});

/** Mount the hook and flush the initial getDownloadItems load, which would
 *  otherwise resolve after queueDownload and wipe queued state. */
async function renderSettled() {
  const utils = renderHook(() => useDownloadsState(SERVER, mockToast));
  await act(async () => {});
  return utils;
}

describe("useDownloadsState queue", () => {
  it("serializes downloads — only one runs at a time", async () => {
    mockStartDownload.mockReturnValue(new Promise(() => {})); // never settles
    const { result } = await renderSettled();

    act(() => {
      result.current.queueDownload(makeItem("a"));
      result.current.queueDownload(makeItem("b"));
    });

    await waitFor(() => {
      expect(mockStartDownload).toHaveBeenCalledTimes(1);
    });
    expect(mockStartDownload.mock.calls[0][2]).toBe("a");
    expect(result.current.getDownload("b")?.status).toBe("queued");
  });

  it("retries with backoff up to 3 times, then surfaces the error and toasts failure exactly once", async () => {
    vi.useFakeTimers();
    mockStartDownload.mockRejectedValue(new Error("error decoding response body"));
    const { result } = renderHook(() => useDownloadsState(SERVER, mockToast));
    await act(async () => {}); // settle initial storage load

    act(() => {
      result.current.queueDownload(makeItem("a"));
    });
    await act(async () => {}); // first attempt fails

    expect(mockStartDownload).toHaveBeenCalledTimes(1);
    // Backoff holds the item — no immediate restart
    await act(async () => {});
    expect(mockStartDownload).toHaveBeenCalledTimes(1);
    // Auto-retries are silent — no toast yet.
    expect(mockToast).not.toHaveBeenCalled();

    // 1s → attempt 2, 3s → attempt 3, 8s → attempt 4 (last), then error
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(mockStartDownload).toHaveBeenCalledTimes(2);
    expect(mockToast).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(mockStartDownload).toHaveBeenCalledTimes(3);
    expect(mockToast).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(8000);
    });
    expect(mockStartDownload).toHaveBeenCalledTimes(4);
    expect(result.current.getDownload("a")?.status).toBe("error");
    expect(result.current.getDownload("a")?.errorMessage).toContain(
      "error decoding response body",
    );
    // Failure toast fires exactly once, only after retries exhaust.
    expect(mockToast).toHaveBeenCalledTimes(1);
    expect(mockToast).toHaveBeenCalledWith(
      expect.stringContaining("download failed"),
      "error",
    );
    expect(mockToast.mock.calls[0][0]).toContain(makeItem("a").title);
  });

  it("manual retryDownload resets the auto-retry budget", async () => {
    vi.useFakeTimers();
    mockStartDownload.mockRejectedValue(new Error("boom"));
    const { result } = renderHook(() => useDownloadsState(SERVER, mockToast));
    await act(async () => {});

    act(() => {
      result.current.queueDownload(makeItem("a"));
    });
    await act(async () => {});
    for (const delay of [1000, 3000, 8000]) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(delay);
      });
      await act(async () => {});
    }
    expect(mockStartDownload).toHaveBeenCalledTimes(4);
    expect(result.current.getDownload("a")?.status).toBe("error");

    act(() => {
      result.current.retryDownload("a");
    });
    await act(async () => {});
    // Fresh budget: manual retry starts attempt 5 immediately
    expect(mockStartDownload).toHaveBeenCalledTimes(5);
  });
});

describe("useDownloadsState persistence", () => {
  it("persists on status change but not on byte-progress-only updates", async () => {
    mockStartDownload.mockReturnValue(new Promise(() => {}));
    const { result } = await renderSettled();

    act(() => {
      result.current.queueDownload(makeItem("a"));
    });
    await waitFor(() => {
      expect(result.current.getDownload("a")?.status).toBe("downloading");
    });
    // Exactly two writes: queued, then downloading. The initial empty list
    // is skipped, and re-renders without a status change must not write —
    // byte-progress ticks reuse the same signature.
    expect(mockSaveDownloadItems).toHaveBeenCalledTimes(2);
    const lastSaved = mockSaveDownloadItems.mock.calls.at(-1)![0] as DownloadItem[];
    expect(lastSaved.find((d) => d.ratingKey === "a")?.status).toBe("downloading");
  });

  it("evicts stale cancelled rows on load and keeps every file-backed row", async () => {
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
    const done = { ...makeItem("done"), status: "complete" as const, completedAt: old };
    const paused = { ...makeItem("paused"), status: "paused" as const };
    const stale = { ...makeItem("stale"), status: "cancelled" as const, cancelledAt: old };
    // Same ratingKey as a kept row on another server: its directory is shared.
    const staleShared = { ...makeItem("done"), serverUri: "https://other.example", status: "cancelled" as const, cancelledAt: old };
    const fresh = { ...makeItem("fresh"), status: "cancelled" as const, cancelledAt: Date.now() };
    mockGetDownloadItems.mockResolvedValueOnce([done, paused, stale, staleShared, fresh]);
    mockDeleteDownload.mockClear();
    const { result } = await renderSettled();

    expect(result.current.downloads.map((d) => `${d.serverUri}|${d.ratingKey}`)).toEqual(
      [done, paused, fresh].map((d) => `${d.serverUri}|${d.ratingKey}`),
    );
    const saved = mockSaveDownloadItems.mock.calls.at(-1)![0] as DownloadItem[];
    expect(saved.map((d) => d.ratingKey)).toEqual(["done", "paused", "fresh"]);
    expect(mockDeleteDownload).toHaveBeenCalledTimes(1);
    expect(mockDeleteDownload).toHaveBeenCalledWith("stale");
  });

  it("stamps cancelledAt when a download is cancelled", async () => {
    mockStartDownload.mockReturnValue(new Promise(() => {}));
    const { result } = await renderSettled();
    act(() => result.current.queueDownload(makeItem("a")));
    act(() => result.current.cancelDownload("a"));
    expect(result.current.getDownload("a")?.cancelledAt).toEqual(expect.any(Number));
  });
});

describe("useDownloadsState download-progress event toasts", () => {
  beforeEach(() => {
    for (const k of Object.keys(eventHandlers)) delete eventHandlers[k];
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  function fireProgress(payload: {
    ratingKey: string;
    bytesDownloaded: number;
    totalBytes: number;
    status: string;
    errorMessage?: string;
    bytesPerSecond?: number;
    etaSeconds?: number | null;
  }) {
    const handlers = eventHandlers["download-progress"] ?? [];
    for (const h of handlers) h({ payload });
  }

  /** Renders the hook and waits for the async `listen()` registration
   *  (dynamic `import("@tauri-apps/api/event")` inside a useEffect) to
   *  land, so tests don't race the mock's own async resolution. */
  async function renderSettledWithListener() {
    const utils = await renderSettled();
    await waitFor(() => {
      expect(eventHandlers["download-progress"]?.length).toBeGreaterThan(0);
    });
    return utils;
  }

  it("shows a success toast with the item title when a download completes", async () => {
    mockStartDownload.mockReturnValue(new Promise(() => {}));
    const { result } = await renderSettledWithListener();

    act(() => {
      result.current.queueDownload(makeItem("a"));
    });
    await waitFor(() => {
      expect(result.current.getDownload("a")?.status).toBe("downloading");
    });

    act(() => {
      fireProgress({
        ratingKey: "a",
        bytesDownloaded: 1000,
        totalBytes: 1000,
        status: "complete",
      });
    });

    expect(mockToast).toHaveBeenCalledWith(
      expect.stringContaining(makeItem("a").title),
      "success",
    );
  });

  it("exposes transfer speed and aggregate remaining time without persisting every tick", async () => {
    mockStartDownload.mockReturnValue(new Promise(() => {}));
    const { result } = await renderSettledWithListener();
    act(() => { result.current.queueDownload(makeItem("a")); result.current.queueDownload(makeItem("b")); });
    await waitFor(() => expect(result.current.downloads).toHaveLength(2));
    const writes = mockSaveDownloadItems.mock.calls.length;
    act(() => fireProgress({ ratingKey: "a", bytesDownloaded: 400, totalBytes: 1000, status: "downloading", bytesPerSecond: 200, etaSeconds: 3 }));
    expect(result.current.getDownload("a")).toMatchObject({ bytesPerSecond: 200, etaSeconds: 3 });
    expect(result.current.bytesPerSecond).toBe(200);
    expect(result.current.etaSeconds).toBe(8);
    expect(mockSaveDownloadItems).toHaveBeenCalledTimes(writes);
  });

  it("does not toast on a user-initiated cancel", async () => {
    mockStartDownload.mockReturnValue(new Promise(() => {}));
    const { result } = await renderSettledWithListener();

    act(() => {
      result.current.queueDownload(makeItem("a"));
    });
    await waitFor(() => {
      expect(result.current.getDownload("a")?.status).toBe("downloading");
    });

    act(() => {
      result.current.cancelDownload("a");
    });
    act(() => {
      fireProgress({
        ratingKey: "a",
        bytesDownloaded: 500,
        totalBytes: 1000,
        status: "cancelled",
      });
    });

    expect(mockToast).not.toHaveBeenCalled();
  });

  it("does not toast on a raw error event still pending auto-retry — only the exhausted-retries path does", async () => {
    mockStartDownload.mockReturnValue(new Promise(() => {}));
    const { result } = await renderSettledWithListener();

    act(() => {
      result.current.queueDownload(makeItem("a"));
    });
    await waitFor(() => {
      expect(result.current.getDownload("a")?.status).toBe("downloading");
    });

    act(() => {
      fireProgress({
        ratingKey: "a",
        bytesDownloaded: 0,
        totalBytes: 1000,
        status: "error",
        errorMessage: "transient",
      });
    });

    expect(mockToast).not.toHaveBeenCalled();
  });
});


describe("download queue controls", () => {
  it("restores interrupted downloads as paused without losing their byte count", async () => {
    mockStartDownload.mockImplementation(() => new Promise(() => {}));
    mockGetDownloadItems.mockResolvedValue([{ ...makeItem("a"), status: "downloading", bytesDownloaded: 400 }]);
    const { result } = await renderSettled();
    expect(result.current.getDownload("a")).toMatchObject({ status: "paused", bytesDownloaded: 400 });
    expect(mockStartDownload).not.toHaveBeenCalled();
    await act(async () => result.current.resumeDownload("a"));
    expect(mockStartDownload).toHaveBeenCalledTimes(1);
  });

  it("keeps a slot until pause acknowledgement, then resumes from the retained item", async () => {
    let finish!: () => void;
    mockStartDownload.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
      .mockImplementation(() => new Promise(() => {}));
    const { result } = await renderSettled();
    act(() => { result.current.queueDownload(makeItem("a")); result.current.queueDownload(makeItem("b")); });
    act(() => result.current.pauseDownload("a"));
    expect(result.current.getDownload("a")?.status).toBe("paused");
    expect(mockStartDownload).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(mockStartDownload).toHaveBeenCalledTimes(2);
    expect(mockStartDownload.mock.calls[1][2]).toBe("b");
  });

  it("pause all stops queued work, reorder persists, resume all uses the new order", async () => {
    let finish!: () => void;
    mockStartDownload.mockImplementationOnce(() => new Promise<void>((resolve) => { finish = resolve; }))
      .mockImplementation(() => new Promise(() => {}));
    const { result } = await renderSettled();
    act(() => { for (const key of ["a", "b", "c"]) result.current.queueDownload(makeItem(key)); });
    act(() => result.current.pauseAll());
    await act(async () => finish());
    expect(result.current.downloads.every((d) => d.status === "paused")).toBe(true);
    expect(mockStartDownload).toHaveBeenCalledTimes(1);
    act(() => result.current.reorderDownloads(["c", "b", "a"]));
    expect((mockSaveDownloadItems.mock.calls.at(-1)![0] as DownloadItem[]).map((d) => d.ratingKey)).toEqual(["c", "b", "a"]);
    await act(async () => result.current.resumeAll());
    expect(mockStartDownload.mock.calls[1][2]).toBe("c");
  });

  it("applies the persisted concurrency setting and rejects limits outside 1–3", async () => {
    mockStartDownload.mockImplementation(() => new Promise(() => {}));
    const { result } = await renderSettled();
    act(() => { result.current.setConcurrency(3); for (const key of ["a", "b", "c", "d"]) result.current.queueDownload(makeItem(key)); });
    expect(mockStartDownload).toHaveBeenCalledTimes(3);
    expect(result.current.getDownload("d")?.status).toBe("queued");
    expect(localStorage.getItem("prexu.downloadConcurrency")).toBe("3");
    act(() => result.current.setConcurrency(4));
    expect(result.current.concurrency).toBe(3);
  });

  it("does not auto-retry a failed transfer after the user pauses it", async () => {
    let fail!: (error: Error) => void;
    mockStartDownload.mockImplementation(() => new Promise<void>((_, reject) => { fail = reject; }));
    const { result } = await renderSettled();
    act(() => result.current.queueDownload(makeItem("a")));
    act(() => result.current.pauseDownload("a"));
    await act(async () => fail(new Error("interrupted")));
    expect(result.current.getDownload("a")?.status).toBe("paused");
    expect(mockToast).not.toHaveBeenCalled();
  });
});


describe("persistent download artwork integration", () => {
  it("loads artwork for restored downloads and removes its cache on deletion", async () => {
    const item = { ...makeItem("cached"), status: "complete" as const };
    mockGetDownloadItems.mockResolvedValue([item]);
    mockLoadArtwork.mockResolvedValue("data:image/jpeg;base64,/9j/");
    const { result } = await renderSettled();
    await waitFor(() => expect(result.current.downloads[0]?.artworkDataUrl).toBe("data:image/jpeg;base64,/9j/"));
    expect(mockLoadArtwork).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.deleteDownload("cached"); });
    expect(mockDeleteArtwork).toHaveBeenCalledWith(expect.objectContaining({ ratingKey: "cached", serverUri: SERVER.uri }));
    expect(result.current.downloads).toEqual([]);
  });

  it("does not supply a different server's token to fill an artwork miss", async () => {
    mockGetDownloadItems.mockResolvedValue([{ ...makeItem("other"), serverUri: "http://other.example", status: "complete" }]);
    await renderSettled();
    await waitFor(() => expect(mockLoadArtwork).toHaveBeenCalledWith(expect.objectContaining({ ratingKey: "other" }), undefined));
  });
});


describe("download capacity before queueing", () => {
  beforeEach(() => { (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {}; });
  afterEach(() => { delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__; });

  it("warns for a whole season and cancellation queues no episodes", async () => {
    mockStorage.mockResolvedValue({ usedBytes: 0, freeBytes: 1500 });
    const { result } = await renderSettled();
    act(() => result.current.queueDownload([makeItem("a"), makeItem("b")]));
    await screen.findByRole("dialog", { name: "Download storage warning" });
    expect(screen.getByText(/Only 1.5 KB is free/)).toBeInTheDocument();
    expect(mockStartDownload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => {});
    expect(result.current.downloads).toEqual([]);
  });

  it("lets the user continue a single oversized download", async () => {
    mockStorage.mockResolvedValue({ usedBytes: 0, freeBytes: 1 });
    mockStartDownload.mockReturnValue(new Promise(() => {}));
    const { result } = await renderSettled();
    act(() => result.current.queueDownload(makeItem("a")));
    await screen.findByRole("dialog");
    fireEvent.click(screen.getByRole("button", { name: "Download anyway" }));
    await waitFor(() => expect(mockStartDownload).toHaveBeenCalledTimes(1));
  });

  it("reserves space for an earlier request when clicks overlap", async () => {
    mockStorage.mockResolvedValue({ usedBytes: 0, freeBytes: 1500 });
    mockStartDownload.mockReturnValue(new Promise(() => {}));
    const { result } = await renderSettled();
    act(() => { result.current.queueDownload(makeItem("a")); result.current.queueDownload(makeItem("b")); });
    await screen.findByRole("dialog");
    expect(screen.getByText(/need 2.0 KB/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await act(async () => {});
    expect(result.current.downloads.map(d => d.ratingKey)).toEqual(["a"]);
  });
});

 it("keeps metadata and artwork when native deletion fails", async () => {
  mockGetDownloadItems.mockResolvedValue([{ ...makeItem("retained"), status: "complete" }]);
  mockDeleteDownload.mockRejectedValueOnce(new Error("file busy"));
  const { result } = await renderSettled();
  await act(async () => { await result.current.deleteDownload("retained"); });
  expect(result.current.downloads).toHaveLength(1);
  expect(mockDeleteArtwork).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith("Could not delete download", "error");
});
