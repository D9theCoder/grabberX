import { access } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { OTHER_LOOKS, chooseLook, expect, makeAccount, mediaPath, removeAccount, solidPng, test, visit } from "./helpers";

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

async function ask(page: Page, name: string) {
  await album(page, name).click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete folder…" }).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toContainText(`Delete ${name}?`);
  await expect(question).toContainText("All 2 files");
  return question;
}

test("deletes a folder from the Library only when confirmed, and brings it back", async ({ page }) => {
  const id = "e2e_del_whole";
  await withAccounts([id, `${id}_next`], two, async () => {
    await visit(page, "/library");
    const question = await ask(page, id);
    await question.getByRole("button", { name: "Cancel" }).click();
    await expect(question).toHaveCount(0);
    expect(await exists(id, "Image")).toBe(true);
    // Escape is no, too.
    await ask(page, id);
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    expect(await exists(id, "Image")).toBe(true);

    await ask(page, id);
    await question.getByRole("button", { name: "Delete folder" }).click();
    await expect(album(page, id)).toHaveCount(0);
    expect(await exists(id)).toBe(false);
    expect(await exists(`${id}_next`, "Image", "1800000000000000201_1.png")).toBe(true);

    await page.getByRole("button", { name: "Undo" }).click();
    await expect(album(page, id)).toBeVisible();
    for (const name of ["archive.sqlite3", ...Object.keys(two)]) expect(await exists(id, name), name).toBe(true);
  });
});

for (const look of OTHER_LOOKS) {
  test(`Escape, Delete folder and Undo work, in ${look}`, async ({ page }) => {
    const id = `e2e_del_${look}`;
    await withAccounts([id], two, async () => {
      await chooseLook(page, look);
      await visit(page, "/library");
      const question = await ask(page, id);
      await page.keyboard.press("Escape");
      await expect(question).toHaveCount(0);
      expect(await exists(id, "Image")).toBe(true);
      await ask(page, id);
      await question.getByRole("button", { name: "Delete folder" }).click();
      await expect(album(page, id)).toHaveCount(0);
      expect(await exists(id)).toBe(false);
      // Each look draws the offer itself.
      await page.getByRole("button", { name: "Undo" }).click();
      await expect(album(page, id)).toBeVisible();
    });
  });
}

test("a folder goes from its own page, and with its last file only when the setting is on", async ({ page }) => {
  const deleteFirst = async () => {
    await page.locator("[data-index='0']").focus();
    await page.keyboard.press("Delete");
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(page.getByRole("alertdialog")).toHaveCount(0);
  };
  await withAccounts(["e2e_del_page", "e2e_last_off", "e2e_last_on"], two, async () => {
    await visit(page, "/library/e2e_del_page");
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Delete folder…" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete folder" }).click();
    await expect(page).toHaveURL(/\/library$/);
    await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
    await expect(album(page, "e2e_del_page")).toHaveCount(0);
    expect(await exists("e2e_del_page")).toBe(false);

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
