import { test, expect, type Page } from "@playwright/test";
import { tauriStubScript } from "./mock-tauri";
import { setupAuthenticatedState } from "./auth-helpers";

/** The collapsed rail's hover label must follow the pointer out. */
test.describe("collapsed rail tooltip", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.addInitScript(tauriStubScript);
    await setupAuthenticatedState(page);
    await page.goto("/");
  });

  async function hoverPlaylists(page: Page) {
    const rail = page.getByRole("navigation", { name: "Main navigation" });
    await rail.getByRole("button", { name: "Collapse navigation" }).click();
    await expect(rail).toHaveAttribute("data-expanded", "false");
    await rail.getByRole("button", { name: "Playlists" }).hover();
    const tip = page.locator(".rail-tooltip");
    await expect(tip).toHaveText("Playlists");
    return { rail, tip };
  }

  test("hides when the pointer moves to the page", async ({ page }) => {
    const { tip } = await hoverPlaylists(page);
    await page.mouse.move(700, 450);
    await expect(tip).toHaveCount(0);
  });

  test("hides when the pointer moves to an empty part of the rail", async ({ page }) => {
    const { rail, tip } = await hoverPlaylists(page);
    // The padding beside the entries: inside the rail, on no entry.
    const box = (await rail.getByRole("button", { name: "Playlists" }).boundingBox())!;
    await page.mouse.move(box.x + box.width + 5, box.y + box.height / 2);
    await expect(tip).toHaveCount(0);
  });

  test("hides when the pointer leaves the window", async ({ page }) => {
    const { tip } = await hoverPlaylists(page);
    await page.mouse.move(-20, 300);
    await expect(tip).toHaveCount(0);
  });
});
