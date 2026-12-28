import { test, expect, type Page } from "@playwright/test";
import { setupAuthenticatedState } from "./auth-helpers";
import { tauriStubScript } from "./mock-tauri";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const base = { summary: "", thumb: "/t", art: "/a", addedAt: 1, updatedAt: 1, duration: 7200000 };
const library: Record<string, Record<string, unknown>> = {
  "100": { ...base, ratingKey: "100", key: "/library/metadata/100", type: "movie", title: "Owned Movie", year: 2020, guid: "plex://movie/owned" },
  "200": { ...base, ratingKey: "200", key: "/library/metadata/200", type: "show", title: "Some Show", year: 2019, guid: "plex://show/someshow", childCount: 2, leafCount: 20, viewedLeafCount: 0 },
  "300": { ...base, ratingKey: "300", key: "/library/metadata/300", type: "episode", title: "Pilot", index: 1, parentIndex: 1, guid: "plex://episode/pilot", parentRatingKey: "250", parentGuid: "plex://season/s", grandparentRatingKey: "200", grandparentGuid: "plex://show/someshow", grandparentTitle: "Some Show" },
};
const online: Record<string, Record<string, unknown>> = {
  owned: { ratingKey: "owned", type: "movie", title: "Owned Movie", year: 2020, originallyAvailableAt: "2020-02-02", thumb: "https://metadata-static.plex.tv/o.jpg" },
  missing: { ratingKey: "missing", type: "movie", title: "Missing Movie", year: 2024, originallyAvailableAt: "2024-05-01" },
  someshow: { ratingKey: "someshow", type: "show", title: "Some Show", year: 2019, originallyAvailableAt: "2019-01-01" },
};

/** A fake account watchlist and a server holding some of its titles. */
async function start(page: Page, path: string, listed: string[]) {
  const plex = { listed: [...listed], refuse: false, failList: false };
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(tauriStubScript);
  await setupAuthenticatedState(page);
  await page.route("**/photo/:/transcode**", (r) => r.fulfill({ contentType: "image/png", body: PNG }));
  await page.route("https://discover.provider.plex.tv/**", (route) => {
    const request = route.request();
    if (request.method() === "OPTIONS") return route.fallback();
    const url = new URL(request.url());
    const id = url.searchParams.get("ratingKey")!;
    if (url.pathname.startsWith("/actions/")) {
      if (plex.refuse || request.method() !== "PUT") return route.fulfill({ status: 500, body: "" });
      plex.listed = plex.listed.filter((x) => x !== id);
      if (url.pathname.endsWith("/addToWatchlist")) plex.listed.unshift(id);
      return route.fulfill({ status: 200, body: "" });
    }
    if (url.pathname.endsWith("/watchlist/all")) {
      if (plex.failList) return route.fulfill({ status: 503, body: "" });
      return route.fulfill({ json: { MediaContainer: { totalSize: plex.listed.length, Metadata: plex.listed.map((x) => online[x]) } } });
    }
    return route.fulfill({ json: { MediaContainer: { Metadata: [online[url.pathname.split("/").pop()!]] } } });
  });
  await page.route(/localhost:32400\/library\/(all\?|metadata\/)/, (route) => {
    const url = new URL(route.request().url());
    const guid = url.searchParams.get("guid");
    const found = url.pathname === "/library/all"
      ? Object.values(library).filter((i) => i.guid === guid)
      : [library[url.pathname.replace("/library/metadata/", "")]].filter(Boolean);
    return route.fulfill({ json: { MediaContainer: { size: found.length, Metadata: found } } });
  });
  await page.goto(path);
  return plex;
}

const card = (page: Page, title: string) => page.locator(".poster-card", { hasText: title });

test("the page lists titles, says what the server has, and opens the right details", async ({ page }) => {
  await start(page, "/", ["missing", "owned", "someshow"]);
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Watchlist" }).click();
  await expect(page).toHaveURL("/watchlist");
  await expect(page.locator(".poster-card")).toHaveCount(3);
  await expect(page.locator(".poster-card").first()).toContainText("Missing Movie");
  await expect(card(page, "Owned Movie")).toContainText("On Server");
  await expect(card(page, "Missing Movie")).not.toContainText("On Server");

  await card(page, "Missing Movie").getByText("Missing Movie").click();
  await expect(page).toHaveURL("/discover/plex/movie/missing");
  await expect(page.getByRole("button", { name: "Remove from Watchlist" })).toBeVisible();
  await page.goBack();
  // The middle of the art is the Play button once hovered.
  await card(page, "Owned Movie").getByText("Owned Movie").click();
  await expect(page).toHaveURL("/item/100");
});

test("filters and sort work and survive going back", async ({ page }) => {
  await start(page, "/watchlist", ["missing", "owned", "someshow"]);
  await page.getByLabel("Sort:").selectOption("release");
  await expect(page.locator(".poster-card").last()).toContainText("Some Show");
  await page.getByLabel("Show:").selectOption("movie");
  await expect(page.locator(".poster-card")).toHaveCount(2);
  await page.getByLabel("Availability:").selectOption("server");
  await expect(page.locator(".poster-card")).toHaveCount(1);
  // The middle of the art is the Play button once hovered.
  await card(page, "Owned Movie").getByText("Owned Movie").click();
  await expect(page).toHaveURL("/item/100");
  await page.goBack();
  await expect(page.getByLabel("Availability:")).toHaveValue("server");
  await expect(page.locator(".poster-card")).toHaveCount(1);
});

test("the poster bookmark and both menus remove a title", async ({ page }) => {
  const plex = await start(page, "/watchlist", ["missing", "owned", "someshow"]);
  await expect(card(page, "Some Show")).toContainText("On Server");
  await card(page, "Some Show").hover();
  await page.getByRole("button", { name: "Remove Some Show from Watchlist", exact: true }).click();
  await expect(page.locator(".poster-card")).toHaveCount(2);
  await expect(page).toHaveURL("/watchlist");
  for (const title of ["Owned Movie", "Missing Movie"]) {
    await card(page, title).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Remove from Watchlist" }).click();
    await expect(card(page, title)).toHaveCount(0);
  }
  await expect(page.getByText("Your Watchlist is empty")).toBeVisible();
  expect(plex.listed).toEqual([]);
});

test("a movie's details button adds and removes it", async ({ page }) => {
  const plex = await start(page, "/item/100", []);
  await page.getByRole("button", { name: "Add to Watchlist", exact: true }).click();
  await expect(page.getByRole("button", { name: "Remove from Watchlist", exact: true })).toBeVisible();
  await expect(page.getByText("Added Owned Movie to your Watchlist")).toBeVisible();
  expect(plex.listed).toEqual(["owned"]);
  await page.getByRole("button", { name: "Remove from Watchlist", exact: true }).click();
  await expect(page.getByRole("button", { name: "Add to Watchlist", exact: true })).toBeVisible();
  expect(plex.listed).toEqual([]);
});

test("an episode's button adds its show", async ({ page }) => {
  const plex = await start(page, "/item/300", []);
  await page.getByRole("button", { name: "Add Show to Watchlist" }).click();
  await expect(page.getByRole("button", { name: "Remove Show from Watchlist" })).toBeVisible();
  expect(plex.listed).toEqual(["someshow"]);
});

test("a refused change leaves the button as it was", async ({ page }) => {
  const plex = await start(page, "/item/100", []);
  plex.refuse = true;
  await page.getByRole("button", { name: "Add to Watchlist", exact: true }).click();
  await expect(page.getByText(/Owned Movie was not added/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add to Watchlist", exact: true })).toBeEnabled();
});

test("a failed load can be retried", async ({ page }) => {
  const plex = await start(page, "/", ["owned"]);
  plex.failList = true;
  await page.getByRole("navigation", { name: "Main navigation" }).getByRole("button", { name: "Watchlist" }).click();
  const retry = page.getByRole("button", { name: /retry|try again/i });
  await expect(retry).toBeVisible();
  plex.failList = false;
  await retry.click();
  await expect(card(page, "Owned Movie")).toBeVisible();
});
