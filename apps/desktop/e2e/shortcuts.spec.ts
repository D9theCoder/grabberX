import { access } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { OTHER_LOOKS, chooseLook, expect, makeAccount, mediaPath, removeAccount, solidPng, stored, test, visit } from "./helpers";

/** The quick ways through the app: Ctrl+K, a link pasted or dropped anywhere, and several accounts at once. */
const exists = (...parts: string[]) => access(mediaPath(...parts)).then(() => true, () => false);
const card = (page: Page, name: string) => page.locator(`[data-album-id="${name}"]`);
const selectionBar = (page: Page) => page.locator("[data-selection], [role=toolbar][aria-label=Selection]").first();
const photo = { "Image/1800000000000000201_1.png": solidPng() };

test("Ctrl+K opens an account by a part of its name", async ({ page }) => {
  const ids = ["e2e_jump_whole_ab", "e2e_jump_whole_cd"];
  for (const id of ids) await makeAccount(id, photo);
  try {
    await visit(page, "/history");
    await page.keyboard.press("Control+k");
    const dialog = page.getByRole("dialog", { name: "Search" });
    await expect(dialog.getByRole("searchbox")).toBeFocused();
    await page.keyboard.type("jump_whole");
    await expect(dialog.getByRole("listitem")).toHaveCount(2);
    await expect(dialog.getByRole("button", { name: ids[0]! })).toHaveAttribute("aria-current", "true");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`/library/${ids[1]}$`));
    await expect(dialog).toHaveCount(0);

    await page.getByRole("heading", { level: 1 }).click({ button: "right" });
    await page.getByRole("menu", { name: "Page" }).getByRole("menuitem", { name: "Search…" }).click();
    await expect(dialog.getByRole("searchbox")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  } finally {
    for (const id of ids) await removeAccount(id);
  }
});

test("several accounts are paused, deleted and brought back together", async ({ page }) => {
  const ids = ["e2e_many_whole_a", "e2e_many_whole_b", "e2e_many_whole_c"];
  for (const id of ids) await makeAccount(id, photo);
  try {
    await visit(page, "/library");
    await card(page, ids[0]!).getByRole("link").click({ modifiers: ["Control"] });
    await page.getByRole("checkbox", { name: `Select ${ids[1]}` }).click();
    await expect(page.getByText("2 accounts selected")).toBeVisible();
    const bar = selectionBar(page);
    await bar.getByRole("button", { name: "Pause updates" }).click();
    await expect(bar.getByRole("button", { name: "Resume updates" })).toBeEnabled();
    expect((await stored("settings.json")).pausedAccounts).toEqual(expect.arrayContaining(ids.slice(0, 2)));

    await bar.getByRole("button", { name: "Delete" }).click();
    const alert = page.getByRole("alertdialog");
    await expect(alert).toContainText("Delete 2 accounts?");
    await expect(alert).toContainText("All 2 files");
    await alert.getByRole("button", { name: "Delete" }).click();
    await expect(alert).toHaveCount(0);
    await expect(card(page, ids[0]!)).toHaveCount(0);
    expect([await exists(ids[0]!), await exists(ids[1]!), await exists(ids[2]!)]).toEqual([false, false, true]);
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(card(page, ids[0]!)).toBeVisible();
    await expect(card(page, ids[1]!)).toBeVisible();
    // With the selection over, a click opens an account again.
    await card(page, ids[2]!).getByRole("link").click();
    await expect(page).toHaveURL(new RegExp(ids[2]!));
  } finally {
    for (const id of ids) await removeAccount(id);
  }
});

for (const look of OTHER_LOOKS) {
  test(`Ctrl+K and the bar of selected accounts work, in ${look}`, async ({ page }) => {
    const ids = [`e2e_quick_${look}_a`, `e2e_quick_${look}_b`];
    for (const id of ids) await makeAccount(id, photo);
    try {
      await chooseLook(page, look);
      await visit(page, "/history");
      const dialog = page.getByRole("dialog", { name: "Search" });
      await page.keyboard.press("Control+k");
      await expect(dialog.getByRole("searchbox")).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.keyboard.press("Control+k");
      await expect(dialog.getByRole("searchbox")).toBeFocused();
      await page.keyboard.type(ids[1]!);
      await expect(dialog.getByRole("listitem")).toHaveCount(1);
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`/library/${ids[1]}$`));

      await visit(page, "/library");
      await card(page, ids[0]!).getByRole("link").click({ modifiers: ["Control"] });
      await page.getByRole("checkbox", { name: `Select ${ids[1]}` }).click();
      await expect(page.getByText("2 accounts selected")).toBeVisible();
      // Glass has a bar of its own.
      const bar = selectionBar(page);
      await bar.getByRole("button", { name: "Pause updates" }).click();
      await expect(bar.getByRole("button", { name: "Resume updates" })).toBeEnabled();
      await bar.getByRole("button", { name: "Delete" }).click();
      await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
      for (const id of ids) {
        await expect(card(page, id)).toHaveCount(0);
        expect(await exists(id)).toBe(false);
      }
    } finally {
      for (const id of ids) await removeAccount(id);
    }
  });
}

const paste = (page: Page, text: string) =>
  page.evaluate((value) => {
    const data = new DataTransfer();
    data.setData("text/plain", value);
    (document.activeElement ?? document.body).dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);

const drop = (page: Page, url: string) =>
  page.evaluate((value) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/uri-list", value);
    for (const kind of ["dragover", "drop"]) document.body.dispatchEvent(new DragEvent(kind, { dataTransfer, bubbles: true, cancelable: true }));
  }, url);

test("a link pasted or dropped on any page fills in the Download form and starts nothing", async ({ page }) => {
  await visit(page, "/history");
  await paste(page, "just some words");
  await paste(page, "look at https://www.instagram.com/e2e.pasted/");
  await expect(page).toHaveURL(/\/\?link=/);
  const account = page.getByRole("combobox", { name: "Account" });
  await expect(account).toHaveValue("e2e.pasted");

  // On the form itself, over what is in it.
  await page.getByRole("heading", { level: 1 }).click();
  await drop(page, "https://x.com/e2e_dropped");
  await expect(account).toHaveValue("e2e_dropped");
  await drop(page, "https://x.com/e2e_dropped/status/2120165612320411776");
  await expect(page.getByText("Only this post", { exact: true })).toBeVisible();
  await expect(account).toHaveValue("e2e_dropped");

  // Pasting into a field is the field's own.
  await visit(page, "/library");
  await page.getByRole("searchbox", { name: "Search accounts and posts" }).focus();
  await paste(page, "https://x.com/e2e_field");
  await expect(page).toHaveURL(/\/library$/);
  await visit(page, "/history");
  await expect(page.getByText(/e2e_pasted|e2e_dropped|e2e.pasted/)).toHaveCount(0);
});
