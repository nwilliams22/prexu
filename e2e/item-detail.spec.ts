import { test, expect } from "@playwright/test";
import { tauriStubScript, mockPlexData } from "./mock-tauri";
import { setupAuthenticatedState } from "./auth-helpers";

test.beforeEach(async ({ page }) => {
  await page.addInitScript(tauriStubScript);
  await setupAuthenticatedState(page);
});

test.describe("Item Detail: Movie", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/library/metadata/100?*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPlexData.movieDetail),
      })
    );
    await page.route("**/library/metadata/100", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPlexData.movieDetail),
      })
    );
    // /similar is tried first by getRelatedItems for movies
    await page.route("**/library/metadata/100/similar*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPlexData.similarItems),
      })
    );
    // Related and extras endpoints
    await page.route("**/library/metadata/100/related*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ MediaContainer: { size: 0, Metadata: [] } }),
      })
    );
    await page.route("**/library/metadata/100/extras*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ MediaContainer: { size: 0, Metadata: [] } }),
      })
    );
  });

  test("mark unwatched clears a rewatch's resume point on the mounted details page", async ({ page }, testInfo) => {
    test.setTimeout(90000);
    await page.route("http://localhost:32400/identity", route => route.fulfill({ json: { MediaContainer: { machineIdentifier: "machine-id-123" } } }));
    const detail = structuredClone(mockPlexData.movieDetail);
    const movie = detail.MediaContainer.Metadata[0]!;
    movie.viewOffset = 124000;
    movie.viewCount = 3;
    let scrobbles = 0;
    let unscrobbles = 0;
    // Keep returning the stale state after unscrobble to exercise Plex ingestion delay.
    await page.route(/\/library\/metadata\/100(?:\?.*)?$/, route => route.fulfill({ json: detail }));
    await page.route("**/:/scrobble?*", route => {
      scrobbles++;
      return route.fulfill({ status: 200, body: "" });
    });
    await page.route("**/:/unscrobble?*", route => {
      unscrobbles++;
      return route.fulfill({ status: 200, body: "" });
    });
    await page.goto("/item/100");
    const resume = page.getByRole("button", { name: /Resume from 2:04/ });
    await expect(resume).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole("button", { name: "Mark as Watched", exact: true })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("before.png") });
    await page.getByRole("button", { name: "Mark as Unwatched", exact: true }).click();
    await expect(resume).toHaveCount(0);
    await expect(page.getByRole("button", { name: "▶ Play", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Mark as Watched", exact: true })).toBeVisible();
    expect(scrobbles).toBe(0);
    expect(unscrobbles).toBe(1);
    await page.screenshot({ path: testInfo.outputPath("after.png") });
    // Simulate the server having ingested unscrobble before a full page reload.
    movie.viewOffset = 0;
    movie.viewCount = 0;
    await page.reload();
    await expect(page.getByRole("button", { name: "▶ Play", exact: true })).toBeVisible();
    await expect(resume).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Mark as Watched", exact: true })).toBeVisible();
  });

  for (const type of ["movie", "episode"]) {
    test(`one watched button flips both ways for a ${type}`, async ({ page }, testInfo) => {
      await page.route("http://localhost:32400/identity", route => route.fulfill({ json: { MediaContainer: { machineIdentifier: "machine-id-123" } } }));
      const item: Record<string, unknown> = {
        ...mockPlexData.movieDetail.MediaContainer.Metadata[0], type, viewCount: 0, viewOffset: 0,
        ...(type === "episode" && {
          title: "Pilot", grandparentTitle: "Test Show", grandparentRatingKey: "200",
          parentTitle: "Season 1", parentRatingKey: "201", parentIndex: 1, index: 1,
        }),
      };
      const calls: string[] = [];
      await page.route(/\/library\/metadata\/100(?:\?.*)?$/, route =>
        route.fulfill({ json: { MediaContainer: { size: 1, Metadata: [item] } } }));
      await page.route(/\/:\/(un)?scrobble\?/, route => {
        const action = route.request().url().includes("unscrobble") ? "unscrobble" : "scrobble";
        calls.push(action);
        item.viewCount = action === "scrobble" ? 1 : 0;
        return route.fulfill({ status: 200, body: "" });
      });
      await page.goto("/item/100");
      const toggle = page.getByRole("button", { name: /^Mark as (Unwatched|Watched)$/ });
      await expect(toggle).toHaveText("Mark as Watched");
      await toggle.click();
      await expect(toggle).toHaveText("Mark as Unwatched");
      await page.screenshot({ path: testInfo.outputPath("watched.png") });
      await page.reload();
      await expect(toggle).toHaveText("Mark as Unwatched");
      await toggle.click();
      await expect(toggle).toHaveText("Mark as Watched");
      expect(calls).toEqual(["scrobble", "unscrobble"]);
    });
  }

  test("shows movie title", async ({ page }) => {
    await page.goto("/item/100");
    await expect(page.getByRole("heading", { name: "Test Movie 1", level: 1 })).toBeVisible();
  });

  test("shows movie year", async ({ page }) => {
    await page.goto("/item/100");
    // Scope to the hero meta row to avoid matching year text elsewhere (e.g. similar items)
    await expect(page.locator("[data-testid='hero-meta-row']").getByText("2024")).toBeVisible();
  });

  test("shows movie summary", async ({ page }) => {
    await page.goto("/item/100");
    await expect(page.getByText("A thrilling test movie about testing.")).toBeVisible();
  });

  test("shows genre tags", async ({ page }) => {
    await page.goto("/item/100");
    // Scope genre assertions to the hero genre row to avoid similar/related card collisions
    const genreRow = page.locator("[data-testid='hero-genre-row']");
    await expect(genreRow.getByText("Action")).toBeVisible();
    await expect(genreRow.getByText("Drama")).toBeVisible();
  });

  test("shows play button", async ({ page }) => {
    await page.goto("/item/100");
    await expect(page.getByRole("heading", { name: "Test Movie 1", level: 1 })).toBeVisible();
    // The movie has a viewOffset so a "Resume" button appears — use role to avoid text collisions
    const playButton = page.getByRole("button", { name: /resume|play/i }).first();
    await expect(playButton).toBeVisible();
  });

  test("shows content rating", async ({ page }) => {
    await page.goto("/item/100");
    await expect(page.getByText("PG-13")).toBeVisible();
  });

  test("shows cast members", async ({ page }) => {
    await page.goto("/item/100");
    // "Actor One" is in cast section (overflow:hidden PosterCard-style buttons).
    // Assert it exists in DOM; also confirm the Cast & Crew section heading is visible.
    await expect(page.getByText("Actor One").first()).toBeAttached();
    await expect(page.getByText("Cast & Crew")).toBeVisible();
  });

  test("page loads without errors", async ({ page }) => {
    await page.goto("/item/100");
    // Verify the h1 renders — stronger than body visibility check
    await expect(page.getByRole("heading", { name: "Test Movie 1", level: 1 })).toBeVisible();
    // Verify the related section rendered from /similar.
    // PosterCard titles use overflow:hidden so use toBeAttached instead of toBeVisible.
    await expect(page.getByText("Similar Movie A")).toBeAttached();
  });
});

test.describe("Item Detail: Show", () => {
  test.beforeEach(async ({ page }) => {
    await page.route("**/library/metadata/200?*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPlexData.showDetail),
      })
    );
    await page.route("**/library/metadata/200", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPlexData.showDetail),
      })
    );
    await page.route("**/library/metadata/200/children*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPlexData.seasons),
      })
    );
    // /similar is tried first by getRelatedItems for shows
    await page.route("**/library/metadata/200/similar*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPlexData.similarShows),
      })
    );
    await page.route("**/library/metadata/200/related*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ MediaContainer: { size: 0, Metadata: [] } }),
      })
    );
    await page.route("**/library/metadata/200/extras*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ MediaContainer: { size: 0, Metadata: [] } }),
      })
    );
  });

  test("shows show title", async ({ page }) => {
    await page.goto("/item/200");
    await expect(page.getByRole("heading", { name: "Test Show 1", level: 1 })).toBeVisible();
  });

  test("shows show summary", async ({ page }) => {
    await page.goto("/item/200");
    await expect(page.getByText("A dramatic TV show for testing.")).toBeVisible();
  });

  test("shows season list", async ({ page }) => {
    await page.goto("/item/200");
    // Scope to the Seasons section heading to confirm the grid rendered
    await expect(page.getByRole("heading", { name: "Seasons", level: 2 })).toBeVisible();
    await expect(page.getByText("Season 1")).toBeVisible();
    await expect(page.getByText("Season 2")).toBeVisible();
  });

  test("shows genre tags", async ({ page }) => {
    await page.goto("/item/200");
    // Scope to the hero genre row to avoid similar/related card collisions
    const genreRow = page.locator("[data-testid='hero-genre-row']");
    await expect(genreRow.getByText("Drama")).toBeVisible();
    await expect(genreRow.getByText("Thriller")).toBeVisible();
  });

  test("shows related shows from /similar", async ({ page }) => {
    await page.goto("/item/200");
    // PosterCard titles use overflow:hidden so they may not pass toBeVisible.
    // Assert the element is in the DOM (proves /similar was fetched + rendered).
    await expect(page.getByText("Similar Show A")).toBeAttached();
  });
});

test.describe("Item Detail: error handling", () => {
  test("shows error when item not found", async ({ page }) => {
    await page.route("**/library/metadata/999*", route =>
      route.fulfill({
        status: 404,
        contentType: "application/json",
        body: JSON.stringify({ MediaContainer: { size: 0, Metadata: [] } }),
      })
    );
    await page.goto("/item/999");
    // A missing item renders plain copy with Retry, not the raw 404 text (prexu-0tzj)
    await expect(page.getByText("This item is no longer on the server.")).toBeVisible();
    await expect(page.getByRole("button", { name: /retry/i })).toBeVisible();
    await expect(page.getByText(/404/)).toHaveCount(0);
  });
});

test.describe("Item Detail: responsive", () => {
  test.beforeEach(async ({ page }) => {
    // Specific sub-resource routes registered first (lower LIFO priority)
    // so the item catch-all below doesn't swallow them with wrong payload.
    await page.route("**/library/metadata/100/similar*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPlexData.similarItems),
      })
    );
    await page.route("**/library/metadata/100/related*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ MediaContainer: { size: 0, Metadata: [] } }),
      })
    );
    await page.route("**/library/metadata/100/extras*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ MediaContainer: { size: 0, Metadata: [] } }),
      })
    );
    // Catch-all for the item itself (registered last = highest LIFO priority)
    await page.route("**/library/metadata/100*", route =>
      route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(mockPlexData.movieDetail),
      })
    );
  });

  test("renders on mobile viewport", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto("/item/100");
    await expect(page.getByRole("heading", { name: "Test Movie 1", level: 1 })).toBeVisible();
  });

  test("renders on tablet viewport", async ({ page }) => {
    await page.setViewportSize({ width: 768, height: 1024 });
    await page.goto("/item/100");
    await expect(page.getByRole("heading", { name: "Test Movie 1", level: 1 })).toBeVisible();
  });
});

test.describe("Item Detail: episode actions", () => {
  for (const viewOffset of [0, 90000]) {
    test(`wraps actions within 1280x800 and keeps tab order (offset ${viewOffset})`, async ({ page }) => {
      await page.route("http://localhost:32400/identity*", route => route.fulfill({ json: { MediaContainer: {} } }));
      await page.setViewportSize({ width: 1280, height: 800 });
      const episode = {
        ...mockPlexData.movieDetail.MediaContainer.Metadata[0],
        ratingKey: "493",
        key: "/library/metadata/493",
        type: "episode",
        title: "Episode 1",
        grandparentTitle: "Prexu QA Seasons",
        grandparentRatingKey: "200",
        parentTitle: "Season 1",
        parentRatingKey: "201",
        parentIndex: 1,
        index: 1,
        viewOffset,
      };
      await page.route(/\/library\/metadata\/493(?:\?.*)?$/, route =>
        route.fulfill({ json: { MediaContainer: { size: 1, Metadata: [episode] } } })
      );
      await page.goto("/item/493");
      const download = page.getByTitle("Download for offline", { exact: true });
      await expect(download).toBeVisible({ timeout: 20000 });
      const actions = download.locator("..").getByRole("button");
      // Play/Resume(+Restart), Watch Together, Watched, Download, File Info, Edit.
      expect(await actions.count()).toBe(viewOffset ? 7 : 6);
      const boxes = await actions.evaluateAll(buttons => buttons.map(button => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return { x, y, width, height };
      }));
      for (const box of boxes) {
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(1280);
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(800);
      }
      expect(new Set(boxes.map(box => Math.round(box.y))).size).toBeGreaterThan(1);
      await actions.first().focus();
      for (let index = 0; index < await actions.count(); index++) {
        await expect(actions.nth(index)).toBeFocused();
        if (index + 1 < await actions.count()) await page.keyboard.press("Tab");
      }
      await expect(page.getByRole("button", { name: "Edit", exact: true })).toBeFocused();
    });
  }
});
