import { test, expect, type Locator, type Page } from "@playwright/test";
import { setupAuthenticatedState } from "./auth-helpers";
import { tauriStubScript, mockPlexData } from "./mock-tauri";

// BAD-638: fresh entry (sidebar click, library switch) and a relaunch start
// at the top; Back from details should restore the same top item (±0 rows).

const COUNT = 400;
const base = mockPlexData.libraryItems.MediaContainer.Metadata[0];
// Enough cast, summary and ratings that the detail page is taller than the
// window; a short page would clamp the scroll to 0 and hide a missing reset.
const Role = Array.from({ length: 12 }, (_, i) => ({ id: i + 1, tag: `Actor ${i}`, role: `Role ${i}` }));
const items = Array.from({ length: COUNT }, (_, i) => ({
  ...base,
  Role,
  studio: "Test Studio",
  summary: "A long test summary. ".repeat(40),
  ratingKey: String(1000 + i),
  key: `/library/metadata/${1000 + i}`,
  title: `${String.fromCharCode(65 + Math.floor(i / 16))} Movie ${i}`,
  titleSort: `${String.fromCharCode(65 + Math.floor(i / 16))} Movie ${i}`,
  type: "movie",
}));

async function mockLibrary(page: Page) {
  // Honour paging like a real server: the grid fetches by visible range.
  await page.route("**/library/sections/*/all*", (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const headers = request.headers();
    const start = Number(url.searchParams.get("X-Plex-Container-Start") ?? headers["x-plex-container-start"] ?? 0);
    const size = Number(url.searchParams.get("X-Plex-Container-Size") ?? headers["x-plex-container-size"] ?? COUNT);
    const page = items.slice(start, start + size);
    return route.fulfill({
      json: { MediaContainer: { size: page.length, totalSize: COUNT, offset: start, Metadata: page } },
    });
  });
  await page.route("**/library/metadata/**", (route) => {
    const match = /\/library\/metadata\/(\d+)(\/[a-z]+)?/.exec(route.request().url());
    if (!match || match[2]) return route.fulfill({ json: { MediaContainer: { size: 0, Metadata: [] } } });
    const item = items.find((it) => it.ratingKey === match[1]) ?? { ...items[0], ratingKey: match[1] };
    return route.fulfill({ json: { MediaContainer: { size: 1, Metadata: [item] } } });
  });
}

/** Index + px offset of the first grid cell whose bottom is below <main>'s top. */
async function topItem(page: Page) {
  return page.evaluate(() => {
    const main = document.querySelector("main")!;
    const top = main.getBoundingClientRect().top;
    let best: { index: number; offset: number } | null = null;
    for (const el of document.querySelectorAll<HTMLElement>("[data-grid-index]")) {
      const rect = el.getBoundingClientRect();
      if (rect.bottom <= top + 1) continue;
      const index = Number(el.dataset.gridIndex);
      if (!best || index < best.index) best = { index, offset: Math.round(rect.top - top) };
    }
    return { ...best!, scrollTop: Math.round(main.scrollTop) };
  });
}

/** Sidebar entry for a library section, or null when this window size has
 *  no visible sidebar (800x600 shows neither sidebar nor bottom bar). */
async function sidebarEntry(page: Page, title: string) {
  const entry = page.locator('nav[aria-label="Main navigation"]:visible').locator(`button[data-tip="${title}"]`);
  return (await entry.count()) ? entry.first() : null;
}

async function scrollMainTo(page: Page, y: number) {
  await page.evaluate((target) => {
    document.querySelector("main")!.scrollTop = target;
  }, y);
  // Let the virtualiser mount/measure the landed rows and the fetch settle.
  await page.waitForTimeout(600);
}

const VIEWPORTS = [
  { width: 800, height: 600 },
  { width: 1024, height: 700 },
  { width: 1280, height: 800 },
  { width: 1920, height: 1080 },
];

async function openLibrary(page: Page, viewport: { width: number; height: number }) {
  await page.setViewportSize(viewport);
  await page.addInitScript(tauriStubScript);
  await setupAuthenticatedState(page);
  await mockLibrary(page);
  await page.goto("/library/1");
  await expect(page.locator('[data-grid-index="0"]').first()).toBeVisible({ timeout: 60000 });
}

for (const viewport of VIEWPORTS) {
  test(`fresh library entry and relaunch start at the top (${viewport.width}x${viewport.height})`, async ({ page }, testInfo) => {
    test.setTimeout(90000);
    await openLibrary(page, viewport);

    // Fresh entry from the sidebar (PUSH), out and back in: starts at the top.
    const tvEntry = await sidebarEntry(page, "TV Shows");
    if (tvEntry) {
      await scrollMainTo(page, 6000);
      await tvEntry.click();
      await expect(page).toHaveURL(/\/library\/2$/);
      await expect.poll(async () => (await topItem(page)).scrollTop).toBe(0);
      await scrollMainTo(page, 3000);
      await (await sidebarEntry(page, "Movies"))!.click();
      await expect(page).toHaveURL(/\/library\/1$/);
      await page.waitForTimeout(600);
      expect((await topItem(page)).scrollTop).toBe(0);
      expect((await topItem(page)).index).toBe(0);
      await page.screenshot({ path: testInfo.outputPath("sidebar-entry.png") });
      await testInfo.attach("sidebar-entry", { path: testInfo.outputPath("sidebar-entry.png"), contentType: "image/png" });
    } else {
      testInfo.annotations.push({ type: "skip-step", description: "no visible sidebar at this size" });
    }

    // Relaunch (full reload; sessionStorage survives in the browser): top.
    await scrollMainTo(page, 6000);
    await page.reload();
    await expect(page.locator('[data-grid-index="0"]').first()).toBeVisible({ timeout: 60000 });
    await page.waitForTimeout(600);
    expect((await topItem(page)).scrollTop).toBe(0);
  });

  // BAD-638: Back must land on the saved top item even when the landing
  // page is fetched and measured after the jump, and when the column count
  // settles after the first render.
  test(`library Back restores the same top item (${viewport.width}x${viewport.height})`, async ({ page }) => {
    test.setTimeout(90000);
    await openLibrary(page, viewport);
    await scrollMainTo(page, 6000);
    const before = await topItem(page);
    expect(before.index).toBeGreaterThan(0);
    const clickIndex = await page.evaluate(() => {
      const top = document.querySelector("main")!.getBoundingClientRect().top;
      const cells = [...document.querySelectorAll<HTMLElement>("[data-grid-index]")];
      const visible = cells.filter((el) => el.getBoundingClientRect().top >= top);
      return Math.min(...visible.map((el) => Number(el.dataset.gridIndex)));
    });
    await page.locator(`[data-grid-index="${clickIndex}"]`).first().locator("img").first().click({ position: { x: 20, y: 20 } });
    await expect(page.getByRole("heading", { name: items[clickIndex].title })).toBeVisible({ timeout: 30000 });
    const saved = JSON.parse(
      (await page.evaluate(() => sessionStorage.getItem("prexu_scroll_/library/1")))!,
    ) as { anchor: { index: number; offset: number } };
    expect(saved.anchor.index).toBe(before.index);
    await page.goBack();
    await expect(page).toHaveURL(/\/library\/1$/);
    await expect.poll(async () => (await topItem(page)).index, { timeout: 10000 }).toBe(before.index);
    await page.waitForTimeout(1000);
    const after = await topItem(page);
    expect(after.index).toBe(before.index);
    expect(Math.abs(after.offset - saved.anchor.offset)).toBeLessThanOrEqual(2);
  });
}

// The detail page used to reset the scroll only on a cold load. Hovering a
// card prefetches its bundle, so an ordinary hover-then-click hit the cache
// and kept whatever offset the previous page had left on <main>.
async function hoverPrefetchThenOpen(page: Page, card: Locator) {
  const prefetched = page.waitForResponse((r) => /\/library\/metadata\/\d+(\?|$)/.test(r.url()));
  await card.hover();
  await prefetched;
  await page.waitForTimeout(300);
  await card.click({ position: { x: 20, y: 20 } });
  await expect(page).toHaveURL(/\/item\/\d+$/);
  await expect(page.locator("main h1").first()).toBeVisible();
  await page.waitForTimeout(300);
  // Guard: the assertions below mean nothing if the page cannot scroll.
  const room = await page.evaluate(() => {
    const main = document.querySelector("main")!;
    return main.scrollHeight - main.clientHeight;
  });
  expect(room).toBeGreaterThan(300);
}

const mainScrollTop = (page: Page) =>
  page.evaluate(() => Math.round(document.querySelector("main")!.scrollTop));

test("details open at the top from a scrolled Home, and Back returns to the same place", async ({ page }) => {
  test.setTimeout(90000);
  await page.setViewportSize({ width: 1280, height: 600 });
  await page.addInitScript(tauriStubScript);
  await setupAuthenticatedState(page);
  await mockLibrary(page);
  await page.goto("/");
  await expect(page.locator(".poster-card").first()).toBeVisible({ timeout: 60000 });
  await scrollMainTo(page, 250);
  const before = await mainScrollTop(page);
  expect(before).toBeGreaterThan(100);

  await hoverPrefetchThenOpen(page, page.locator(".poster-card:visible").last());
  expect(await mainScrollTop(page)).toBe(0);

  await page.goBack();
  await expect.poll(() => mainScrollTop(page)).toBe(before);
});

test("details open at the top from a scrolled library grid", async ({ page }) => {
  test.setTimeout(90000);
  await openLibrary(page, { width: 1280, height: 600 });
  await scrollMainTo(page, 300);
  await hoverPrefetchThenOpen(page, page.locator("[data-grid-index] .poster-card:visible").nth(6));
  expect(await mainScrollTop(page)).toBe(0);
});
