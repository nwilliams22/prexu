import { test, expect, type Page } from "@playwright/test";
import { setupAuthenticatedState } from "./auth-helpers";
import { tauriStubScript, mockPlexData } from "./mock-tauri";

// BAD-668: at any scroll depth in a large, paged section the viewport must be
// filled with rendered rows (real cards or skeletons), never an empty band.

const COUNT = 500;
const base = mockPlexData.libraryItems.MediaContainer.Metadata[0];
const items = Array.from({ length: COUNT }, (_, i) => ({
  ...base,
  ratingKey: String(1000 + i),
  key: `/library/metadata/${1000 + i}`,
  title: `${String.fromCharCode(65 + Math.floor(i / 20))} Movie ${i}`,
  titleSort: `${String.fromCharCode(65 + Math.floor(i / 20))} Movie ${i}`,
  type: "movie",
}));

async function mockLibrary(page: Page) {
  // Page like a real server, with a little latency so skeletons are on
  // screen while a deep range loads.
  await page.route("**/library/sections/*/all*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = request.headers();
    const start = Number(url.searchParams.get("X-Plex-Container-Start") ?? headers["x-plex-container-start"] ?? 0);
    const size = Number(url.searchParams.get("X-Plex-Container-Size") ?? headers["x-plex-container-size"] ?? COUNT);
    const slice = items.slice(start, start + size);
    await new Promise((resolve) => setTimeout(resolve, 150));
    return route.fulfill({
      json: { MediaContainer: { size: slice.length, totalSize: COUNT, offset: start, Metadata: slice } },
    });
  });
}

/** Largest vertical stretch of <main>'s visible area not covered by any
 *  rendered grid row (a row of cards or skeletons, including its bottom
 *  gap), plus the rendered item range for diagnostics. */
async function viewportGap(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector("main")!;
    const box = main.getBoundingClientRect();
    const spans = [...document.querySelectorAll<HTMLElement>('[data-row-kind="cards"]')]
      .filter((row) => row.querySelector("[data-grid-index]"))
      .map((row) => ({
        rect: row.getBoundingClientRect(),
        index: Number(row.querySelector<HTMLElement>("[data-grid-index]")!.dataset.gridIndex),
      }))
      .filter(({ rect }) => rect.height > 0 && rect.bottom > box.top && rect.top < box.bottom);
    const intervals = spans
      .map(({ rect }) => [Math.max(rect.top, box.top), Math.min(rect.bottom, box.bottom)] as const)
      .sort((a, b) => a[0] - b[0]);
    let gap = 0;
    let cursor = box.top;
    for (const [top, bottom] of intervals) {
      gap = Math.max(gap, top - cursor);
      cursor = Math.max(cursor, bottom);
    }
    gap = Math.max(gap, box.bottom - cursor);
    const indexes = spans.map((s) => s.index);
    return {
      gap: Math.round(gap),
      first: indexes.length ? Math.min(...indexes) : -1,
      last: indexes.length ? Math.max(...indexes) : -1,
      scrollTop: Math.round(main.scrollTop),
      scrollHeight: main.scrollHeight,
    };
  });
}

const VIEWPORTS = [
  { width: 1024, height: 700 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
];

for (const viewport of VIEWPORTS) {
  test(`deep scroll keeps the viewport filled (${viewport.width}x${viewport.height})`, async ({ page }, testInfo) => {
    test.setTimeout(90000);
    await page.setViewportSize(viewport);
    await page.addInitScript(tauriStubScript);
    await setupAuthenticatedState(page);
    await mockLibrary(page);
    await page.goto("/library/1");
    await expect(page.locator('[data-grid-index="0"]').first()).toBeVisible({ timeout: 60000 });

    for (const fraction of [0.3, 0.6, 0.9, 0.45]) {
      await page.evaluate((f) => {
        const main = document.querySelector("main")!;
        main.scrollTop = Math.round((main.scrollHeight - main.clientHeight) * f);
      }, fraction);
      // Immediately after the jump (skeletons may still be showing) and once
      // the range has loaded and measured, the viewport stays filled.
      await page.waitForTimeout(100);
      const early = await viewportGap(page);
      await page.waitForTimeout(1200);
      const settled = await viewportGap(page);
      const shot = testInfo.outputPath(`deep-${Math.round(fraction * 100)}.png`);
      await page.screenshot({ path: shot });
      await testInfo.attach(`deep-${Math.round(fraction * 100)}`, { path: shot, contentType: "image/png" });
      expect(early.gap, `early ${fraction}: ${JSON.stringify(early)}`).toBeLessThanOrEqual(2);
      expect(settled.gap, `settled ${fraction}: ${JSON.stringify(settled)}`).toBeLessThanOrEqual(2);
    }
  });
}
