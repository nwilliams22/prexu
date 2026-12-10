import { describe, it, expect, beforeEach } from "vitest";
import {
  saveDownloadItems,
  getDownloadItems,
  evictStaleDownloadRows,
  CANCELLED_DOWNLOAD_RETENTION_MS,
} from "./downloads";
import { STORAGE_KEYS } from "./backends";
import type { DownloadItem, DownloadStatus } from "../../types/downloads";

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 11, 10);

function row(ratingKey: string, status: DownloadStatus, extra: Partial<DownloadItem> = {}): DownloadItem {
  return {
    ratingKey, title: `QA title ${ratingKey}`, subtitle: "2026", type: "movie", thumb: "/thumb",
    partKey: "/part", fileName: "qa.mp4", fileSize: 1, serverUri: "http://qa.example",
    status, bytesDownloaded: 1, ...extra,
  };
}

beforeEach(() => localStorage.clear());

it("keeps artwork bytes out of localStorage download metadata", async () => {
  await saveDownloadItems([row("2", "complete", { artworkDataUrl: "data:image/jpeg;base64,/9j/" })]);
  expect((await getDownloadItems())[0]).toEqual(expect.objectContaining({ ratingKey: "2" }));
  expect((await getDownloadItems())[0]).not.toHaveProperty("artworkDataUrl");
});

describe("evictStaleDownloadRows", () => {
  it("never evicts a row that may still have a file on disk or be downloading", () => {
    const ancient = NOW - 10 * 365 * DAY;
    const fileBacked: DownloadStatus[] = ["complete", "downloading", "queued", "paused", "error"];
    const items = fileBacked.map((s, i) => row(String(i), s, { completedAt: ancient, cancelledAt: ancient }));
    const { kept, evicted, changed } = evictStaleDownloadRows(items, NOW);
    expect(kept).toEqual(items);
    expect(evicted).toEqual([]);
    expect(changed).toBe(false);
  });

  it("evicts cancelled rows only once the retention period has passed", () => {
    const fresh = row("a", "cancelled", { cancelledAt: NOW - CANCELLED_DOWNLOAD_RETENTION_MS + 1 });
    const stale = row("b", "cancelled", { cancelledAt: NOW - CANCELLED_DOWNLOAD_RETENTION_MS });
    const { kept, evicted, changed } = evictStaleDownloadRows([fresh, stale], NOW);
    expect(kept).toEqual([fresh]);
    expect(evicted).toEqual([stale]);
    expect(changed).toBe(true);
  });

  it("stamps legacy or future-dated cancelled rows instead of dropping them", () => {
    const legacy = row("a", "cancelled");
    const future = row("b", "cancelled", { cancelledAt: NOW + DAY });
    const { kept, evicted, changed } = evictStaleDownloadRows([legacy, future], NOW);
    expect(evicted).toEqual([]);
    expect(kept.map((d) => d.cancelledAt)).toEqual([NOW, NOW]);
    expect(changed).toBe(true);
  });
});

describe("prexu_downloads stays bounded under churn", () => {
  it("1000 live rows + 30 days of churn: < 5 MB, JSON.parse < 50 ms, no live row lost", async () => {
    // Realistic-to-heavy rows: long episode titles, server URIs, error text.
    const pad = (s: string, n: number) => s + "x".repeat(Math.max(0, n - s.length));
    const live: DownloadItem[] = Array.from({ length: 1000 }, (_, i) => {
      const status = (["complete", "complete", "complete", "paused", "queued", "error"] as const)[i % 6];
      return row(`live-${i}`, i === 0 ? "downloading" : status, {
        type: "episode", title: pad(`Episode ${i}`, 120), grandparentTitle: pad("Show", 120),
        subtitle: "S01E01", thumb: pad(`/library/metadata/${i}/thumb/1700000000`, 80),
        partKey: pad(`/library/parts/${i}/1700000000/file.mkv`, 90), fileName: pad(`ep${i}`, 120) + ".mkv",
        serverUri: "https://10-0-0-2.0123456789abcdef0123456789abcdef.plex.direct:32400",
        fileSize: 4_000_000_000, bytesDownloaded: 2_000_000_000, completedAt: NOW - 400 * DAY,
        errorMessage: status === "error" ? pad("Network error", 200) : undefined, parentIndex: 1, index: i,
      });
    });
    const liveKeys = new Set(live.map((d) => d.ratingKey));
    await saveDownloadItems(live);

    // 90 simulated days (three retention windows) of 40 added-then-cancelled
    // downloads per day, one app start per day running the load-time eviction.
    const perDay = 40;
    let peakBytes = 0;
    let peakRaw = "";
    for (let day = 1; day <= 90; day++) {
      const now = NOW + day * DAY;
      const { kept } = evictStaleDownloadRows(await getDownloadItems(), now);
      const churn = Array.from({ length: perDay }, (_, j) =>
        row(`churn-${day}-${j}`, "cancelled", { ...live[1], ratingKey: `churn-${day}-${j}`, status: "cancelled", cancelledAt: now }),
      );
      await saveDownloadItems([...kept, ...churn]);

      const raw = localStorage.getItem(STORAGE_KEYS.DOWNLOADS)!;
      const bytes = new TextEncoder().encode(raw).length;
      if (bytes > peakBytes) [peakBytes, peakRaw] = [bytes, raw];
      const parsed = JSON.parse(raw) as DownloadItem[];

      // Every live row survives every day.
      expect(parsed.filter((d) => liveKeys.has(d.ratingKey))).toHaveLength(1000);
      // Cancelled rows are bounded by the retention window.
      expect(parsed.length).toBeLessThanOrEqual(1000 + perDay * 30);
    }
    // Median of 5 parses of the largest value seen, so a GC pause on a busy
    // runner does not decide the result.
    const samples = Array.from({ length: 5 }, () => {
      const t0 = performance.now();
      JSON.parse(peakRaw);
      return performance.now() - t0;
    }).sort((a, b) => a - b);
    const parseMs = samples[2];
    process.stdout.write(`[prexu-wl3b.10] peak prexu_downloads ${(peakBytes / 1024 / 1024).toFixed(2)} MB, median JSON.parse ${parseMs.toFixed(2)} ms\n`);
    expect(peakBytes).toBeLessThan(5 * 1024 * 1024);
    expect(parseMs).toBeLessThan(50);
  });
});
