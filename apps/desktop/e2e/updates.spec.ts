import { existsSync } from "node:fs";
import { expect, makeAccount, removeAccount, test, visit } from "./helpers";

/** The Updates menu is in the sidebar, drawn apart from the page, so nothing but its own reading keeps it current. */
test("the Updates menu follows an account to its new name, and lets go of one that was deleted", async ({ page }) => {
  // Without gallery-dl a check ends at once and says so of every account. With it, the check would ask the site.
  test.skip(existsSync(process.env.GATHER_GALLERY_DL ?? "C:\\tools\\gallery-dl.exe"), "gallery-dl is installed: the check would use the internet");
  const [old, renamed, gone] = ["e2e_upd_old", "e2e_upd_new", "e2e_upd_gone"];
  for (const name of [old, gone]) await makeAccount(name);
  try {
    await visit(page, "/library");
    const button = page.locator("button[aria-expanded][aria-label*='pdates']");
    const menu = page.getByRole("region", { name: "Updates" });
    await button.click();
    await menu.getByRole("button", { name: "Check for updates" }).click();
    await menu.getByText(/^Not checked/).click();
    await expect(menu.getByRole("listitem").filter({ hasText: old })).toBeVisible();
    await expect(menu.getByRole("listitem").filter({ hasText: gone })).toBeVisible();
    // Only these are asked again, and the rest of the panel stays.
    await menu.getByRole("button", { name: /^Check (these|again|all \d+)/ }).first().click();
    await expect(menu.getByRole("button", { name: "Check for updates" })).toBeEnabled();
    await expect(menu.getByRole("listitem").filter({ hasText: old })).toBeVisible();

    // Deleted in Explorer while the menu is open.
    await removeAccount(gone);
    await expect(menu.getByRole("listitem").filter({ hasText: gone })).toHaveCount(0, { timeout: 20_000 });

    await page.keyboard.press("Escape");
    await page.locator(`[data-album-id="${old}"]`).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    await page.getByLabel("New folder name").fill(renamed);
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(page.locator(`[data-album-id="${renamed}"]`)).toBeVisible();
    await button.click();
    await menu.getByText(/^Not checked/).click();
    await expect(menu.getByRole("listitem").filter({ hasText: renamed })).toBeVisible();
    await expect(menu.getByRole("listitem").filter({ hasText: old })).toHaveCount(0);
  } finally {
    for (const name of [old, renamed, gone]) await removeAccount(name);
  }
});
