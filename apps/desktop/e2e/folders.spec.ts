import { access } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { chooseGlass, chooseShadcn, expect, makeAccount, mediaPath, removeAccount, solidPng, test, visit } from "./helpers";

/** Deleting an account's whole folder, and with its last file. Every test has accounts of its own. */
const exists = (...parts: string[]) => access(mediaPath(...parts)).then(() => true, () => false);
const two = { "Image/1800000000000000201_1.png": solidPng(), "Image/1800000000000000202_1.png": solidPng(160, 120, [140, 90, 90]) };

async function withAccounts(names: string[], files: Record<string, Buffer>, run: () => Promise<void>) {
  for (const name of names) await makeAccount(name, files);
  try {
    await run();
  } finally {
    for (const name of names) await removeAccount(name);
  }
}

const album = (page: Page, name: string) => page.locator(`[data-album-id="${name}"]`);

const LOOKS = { Classic: async () => {}, "Liquid Glass": chooseGlass, shadcn: chooseShadcn };
for (const [look, choose] of Object.entries(LOOKS)) {
  const id = `e2e_del_${look.split(" ")[0]!.toLowerCase()}`;
  test(`deletes a folder from the Library only when confirmed, and brings it back, in ${look}`, async ({ page }) => {
    await withAccounts([id, `${id}_next`], two, async () => {
      await choose(page);
      await visit(page, "/library");
      const ask = async () => {
        await album(page, id).click({ button: "right" });
        await page.getByRole("menuitem", { name: "Delete folder…" }).click();
        await expect(page.getByRole("alertdialog")).toContainText(`Delete ${id}?`);
        await expect(page.getByRole("alertdialog")).toContainText("All 2 files");
      };
      await ask();
      await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      expect(await exists(id, "Image")).toBe(true);
      // Escape is no, too.
      await ask();
      await page.keyboard.press("Escape");
      await expect(page.getByRole("alertdialog")).toHaveCount(0);
      expect(await exists(id, "Image")).toBe(true);

      await ask();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete folder" }).click();
      await expect(album(page, id)).toHaveCount(0);
      expect(await exists(id)).toBe(false);
      expect(await exists(`${id}_next`, "Image", "1800000000000000201_1.png")).toBe(true);

      await page.getByRole("button", { name: "Undo" }).click();
      await expect(album(page, id)).toBeVisible();
      for (const name of ["archive.sqlite3", ...Object.keys(two)]) expect(await exists(id, name), name).toBe(true);
    });
  });
}

test("deleting from the account's page goes back to the Library", async ({ page }) => {
  await withAccounts(["e2e_del_page"], two, async () => {
    await visit(page, "/library/e2e_del_page");
    await page.getByRole("button", { name: "Delete folder" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete folder" }).click();
    await expect(page).toHaveURL(/\/library$/);
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(album(page, "e2e_del_page")).toHaveCount(0);
    expect(await exists("e2e_del_page")).toBe(false);
  });
});

test("the folder goes with its last file only when the setting is on", async ({ page }) => {
  const deleteFirst = async () => {
    await page.locator("[data-index='0']").focus();
    await page.keyboard.press("Delete");
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  };
  await withAccounts(["e2e_last_off", "e2e_last_on"], two, async () => {
    await visit(page, "/library/e2e_last_off");
    await deleteFirst();
    await expect(page.locator("[data-index]")).toHaveCount(1);
    await deleteFirst();
    await expect(page.locator("[data-index]")).toHaveCount(0);
    expect(await exists("e2e_last_off", "archive.sqlite3")).toBe(true);

    const toggle = page.getByRole("switch", { name: "Remove empty accounts" });
    const saved = page.getByRole("status").filter({ hasText: "Saved" });
    await visit(page, "/settings");
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(saved).toBeVisible();
    try {
      await visit(page, "/library/e2e_last_on");
      await deleteFirst();
      await expect(page.locator("[data-index]")).toHaveCount(1);
      expect(await exists("e2e_last_on", "archive.sqlite3")).toBe(true);
      await deleteFirst();
      await expect(page.getByText("This folder is in the Recycle Bin.")).toBeVisible();
      expect(await exists("e2e_last_on")).toBe(false);
    } finally {
      await visit(page, "/settings");
      await toggle.click();
      await expect(toggle).not.toBeChecked();
      await expect(saved).toBeVisible();
    }
  });
});
