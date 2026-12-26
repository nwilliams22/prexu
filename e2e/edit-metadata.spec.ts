import { test, expect, type Page } from "@playwright/test";
import { setupAuthenticatedState } from "./auth-helpers";
import { tauriStubScript } from "./mock-tauri";

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** A fake Plex item that remembers edits, and a log of every write. */
async function mockEditablePlex(page: Page) {
  const writes: { method: string; path: string; params: Record<string, string>; bytes: number }[] = [];
  const state = { failNextEdit: false };
  const item: Record<string, unknown> = {
    ratingKey: "100", key: "/library/metadata/100", type: "movie", title: "Test Movie 1", year: 2024,
    librarySectionID: 1, summary: "Before.", thumb: "/library/metadata/100/thumb/1", art: "/library/metadata/100/art/1",
    addedAt: 1, updatedAt: 1, duration: 7200000, Genre: [{ tag: "Action" }, { tag: "Drama" }], Field: [],
  };
  const posters = [
    { ratingKey: "metadata://posters/a", key: "/a", thumb: "/a", selected: true },
    { ratingKey: "metadata://posters/b", key: "/b", thumb: "/b", selected: false },
  ];
  const select = (id: string) => posters.forEach((p) => { p.selected = p.ratingKey === id; });

  await page.route("**/photo/:/transcode**", (r) => r.fulfill({ contentType: "image/png", body: PNG }));
  await page.route(/\/library\/(metadata\/100|sections\/1\/all)/, (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const params = Object.fromEntries(url.searchParams);
    const method = request.method();
    if (method === "PUT" || method === "POST") {
      writes.push({ method, path: url.pathname, params, bytes: request.postDataBuffer()?.length ?? 0 });
      if (url.pathname.endsWith("/all")) {
        if (state.failNextEdit) {
          state.failNextEdit = false;
          return route.fulfill({ status: 500, body: "" });
        }
        for (const [k, v] of Object.entries(params)) if (k.endsWith(".value")) item[k.slice(0, -6)] = v;
      } else if (method === "POST") {
        posters.push({ ratingKey: "upload://posters/new", key: "/new", thumb: "/new", selected: false });
        select("upload://posters/new");
      } else select(params.url!);
      return route.fulfill({ status: 200, body: "" });
    }
    if (method !== "GET") return route.fallback();
    if (url.pathname.endsWith("/posters")) return route.fulfill({ json: { MediaContainer: { Metadata: posters } } });
    const list = url.pathname === "/library/metadata/100" || url.pathname.endsWith("/all") ? [item] : [];
    return route.fulfill({ json: { MediaContainer: { size: list.length, totalSize: list.length, Metadata: list } } });
  });
  return { writes, posters, state };
}

async function start(page: Page, path: string) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(tauriStubScript);
  await setupAuthenticatedState(page);
  const plex = await mockEditablePlex(page);
  await page.goto(path);
  return plex;
}

test("edits a movie's fields and tags from the details page", async ({ page }, testInfo) => {
  const { writes } = await start(page, "/item/100");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Test Movie 1" });
  await expect(dialog.getByLabel("Title", { exact: true })).toHaveValue("Test Movie 1");
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toBeDisabled();
  await page.screenshot({ path: testInfo.outputPath("general.png") });

  const released = dialog.getByLabel("Originally Available", { exact: true });
  await released.fill("2026-02-30");
  await expect(dialog.getByRole("alert")).toContainText("must be a date");
  await expect(dialog.getByRole("button", { name: "Save Changes" })).toBeDisabled();
  await released.fill("");
  await dialog.getByRole("button", { name: "Lock Originally Available" }).click();

  await dialog.getByLabel("Title", { exact: true }).fill("Renamed & Fixed");
  await dialog.getByRole("tab", { name: "Tags" }).click();
  await dialog.getByRole("button", { name: "Remove Drama from Genres" }).click();
  await dialog.getByLabel("Add to Genres").fill("Horror");
  await dialog.getByLabel("Add to Genres").press("Enter");
  await page.screenshot({ path: testInfo.outputPath("tags.png") });
  await dialog.getByRole("button", { name: "Save Changes" }).click();

  await expect(dialog).toBeHidden();
  await expect(page.getByRole("heading", { name: "Renamed & Fixed" })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0]).toMatchObject({ method: "PUT", path: "/library/sections/1/all" });
  expect(writes[0]!.params).toEqual({
    type: "1", id: "100", "title.value": "Renamed & Fixed", "title.locked": "1",
    "genre[0].tag.tag": "Action", "genre[1].tag.tag": "Horror", "genre[].tag.tag-": "Drama", "genre.locked": "1",
  });
});

test("uploads a poster from the library card's pencil", async ({ page }, testInfo) => {
  const { writes, posters } = await start(page, "/library/1");
  const card = page.locator(".poster-card").first();
  await card.hover();
  await page.screenshot({ path: testInfo.outputPath("card.png") });
  await card.getByRole("button", { name: "Edit Test Movie 1" }).click();
  await expect(page).toHaveURL(/\/library\/1$/);
  const dialog = page.getByRole("dialog", { name: "Edit Test Movie 1" });
  await dialog.getByRole("tab", { name: "Poster" }).click();
  await expect(dialog.getByRole("radio")).toHaveCount(2);
  await dialog.getByLabel("Upload Poster").setInputFiles({ name: "p.png", mimeType: "image/png", buffer: PNG });
  await expect(dialog.getByRole("radio", { name: "New image" }).locator("img")).toHaveAttribute("src", /^data:image\/png/);
  await page.screenshot({ path: testInfo.outputPath("poster.png") });
  expect(writes).toHaveLength(0);

  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(dialog).toBeHidden();
  expect(writes.map((w) => `${w.method} ${w.path}`)).toEqual([
    "POST /library/metadata/100/posters", "PUT /library/sections/1/all",
  ]);
  expect(writes[0]!.bytes).toBe(PNG.length);
  expect(writes[1]!.params).toMatchObject({ "thumb.locked": "1" });
  expect(posters.find((p) => p.selected)?.ratingKey).toBe("upload://posters/new");
});

test("a failed save keeps the edits, and a retry does not repeat finished steps", async ({ page }) => {
  const { writes, state } = await start(page, "/item/100");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Summary", { exact: true }).fill("After.");
  await dialog.getByRole("tab", { name: "Poster" }).click();
  await dialog.getByRole("radio", { name: "Poster 2" }).click();
  state.failNextEdit = true;
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(dialog.getByRole("alert")).toContainText("error 500");
  await dialog.getByRole("button", { name: "Save Changes" }).click();
  await expect(dialog).toBeHidden();
  expect(writes.map((w) => w.path)).toEqual([
    "/library/metadata/100/poster", "/library/sections/1/all", "/library/sections/1/all",
  ]);
});

test("cancel changes nothing", async ({ page }) => {
  const { writes } = await start(page, "/item/100");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title", { exact: true }).fill("Nope");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(writes).toHaveLength(0);
});
