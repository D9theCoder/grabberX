import { mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { Page } from "@playwright/test";
import { OTHER_LOOKS, accountFor, chooseLook, expect, mediaPath, solidPng, stored, test, visit } from "./helpers";

// They fill and clear the one state folder.
test.describe.configure({ mode: "serial" });

const MB = 1024 * 1024;
const account = "e2e_storage";
accountFor(account, async () => ({ "Image/1800000000000000001_1.png": solidPng() }));

const home = (path: string) => join(process.env.GATHER_HOME!, path);

async function fill(): Promise<void> {
  for (const [path, size] of [["drive-cache/chunks/e2e_0.bin", 3 * MB], ["offline-thumbs/e2e.webp", MB]] as const) {
    await mkdir(dirname(home(path)), { recursive: true });
    await writeFile(home(path), Buffer.alloc(size));
  }
}

const row = (page: Page, id: string) => page.locator(`[data-storage="${id}"]`);

test("an item is cleared by itself after a question, and a limit saves only when asked", async ({ page }) => {
  await fill();
  await visit(page, "/settings?tab=storage");
  await expect(row(page, "driveCache")).toHaveText("3 MB");
  await expect(row(page, "phoneThumbs")).toHaveText("1 MB");

  await page.getByRole("button", { name: "Clear Opened Drive files" }).click();
  const question = page.getByRole("alertdialog");
  await expect(question).toContainText("This frees 3 MB.");
  await expect(question).toContainText("Google Drive and accounts kept on this PC are not touched.");
  await question.getByRole("button", { name: "Cancel" }).click();
  await expect(row(page, "driveCache")).toHaveText("3 MB");

  await page.getByRole("button", { name: "Clear Opened Drive files" }).click();
  await question.getByRole("button", { name: "Clear" }).click();
  await expect(question).toBeHidden();
  await expect(row(page, "driveCache")).toHaveText("0 B");
  await expect(row(page, "phoneThumbs")).toHaveText("1 MB");
  expect(await readdir(mediaPath(account))).toEqual(expect.arrayContaining(["Image", "archive.sqlite3"]));

  await fill();
  await visit(page, "/settings?tab=storage");
  await expect(row(page, "driveCache")).toHaveText("3 MB");
  const button = page.getByRole("button", { name: /^Limit for opened Drive files: / });
  const before = await button.getAttribute("aria-label");
  await button.click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("3 MB used");
  await dialog.getByRole("button", { name: "1 GB", exact: true }).click();
  await expect(dialog.getByRole("button", { name: "Set to 1 GB" })).toBeVisible();
  await expect(dialog).toContainText("Nothing stored now is removed.");
  await dialog.getByLabel("Or type a size (GB)").fill("much");
  await expect(dialog).toContainText("Type a number of GB");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  await expect(button).toHaveAccessibleName(before!);

  await button.click();
  await dialog.getByLabel("Or type a size (GB)").fill("3,5");
  await dialog.getByRole("button", { name: "Set to 3.5 GB" }).click();
  await expect(dialog).toBeHidden();
  await expect(button).toHaveAccessibleName("Limit for opened Drive files: 3.5 GB");
  expect((await stored("drive.json")).cacheLimitMB).toBe(3584);
  await button.click();
  await dialog.getByLabel("Or type a size (GB)").fill("2");
  await dialog.getByRole("button", { name: "Set to 2 GB" }).click();
  await expect(dialog).toBeHidden();
});

for (const look of OTHER_LOOKS) {
  test(`Clear and the limit's dialog work, in ${look}`, async ({ page }) => {
    await fill();
    await chooseLook(page, look);
    await visit(page, "/settings?tab=storage");
    await expect(row(page, "driveCache")).toHaveText("3 MB");
    await page.getByRole("button", { name: "Clear Opened Drive files" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Clear" }).click();
    await expect(row(page, "driveCache")).toHaveText("0 B");

    const button = page.getByRole("button", { name: /^Limit for opened Drive files: / });
    const dialog = page.getByRole("dialog");
    // The last one is what the other tests start from.
    for (const size of ["3", "2"]) {
      await button.click();
      await dialog.getByLabel("Or type a size (GB)").fill(size);
      await dialog.getByRole("button", { name: `Set to ${size} GB` }).click();
      await expect(dialog).toBeHidden();
      await expect(button).toHaveAccessibleName(`Limit for opened Drive files: ${size} GB`);
    }
  });
}

test("the sizes are read only once Storage is opened, and move nothing when they arrive late", async ({ page }) => {
  await fill();
  let release = () => {};
  let asked = 0;
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/storage", async (route) => {
    asked += 1;
    await held;
    await route.continue();
  });
  await visit(page, "/settings");
  expect(asked).toBe(0);
  await page.getByRole("tab", { name: "Storage" }).click();
  const places = () =>
    page.locator("#panel-storage [data-row]").evaluateAll((rows) => rows.slice(0, 12).map((item) => Math.round(item.getBoundingClientRect().top)));
  await expect(page.getByText("Reading sizes…")).toBeVisible();
  const before = await places();
  release();
  await expect(row(page, "driveCache")).toHaveText("3 MB");
  expect(await places()).toEqual(before);
  expect(asked).toBe(1);
});

test("a failure can be tried again or closed", async ({ page }) => {
  await fill();
  await page.route("**/api/storage", (route) => route.fulfill({ status: 500, body: "{}" }));
  await page.goto("/settings?tab=storage");
  await expect(page.getByText("Sizes couldn't be read")).toBeVisible();
  await page.unroute("**/api/storage");
  await page.getByRole("button", { name: "Try again" }).first().click();
  await expect(row(page, "driveCache")).toHaveText("3 MB");

  // The Clear itself fails: said in a notice that stays away once it is closed.
  await page.route("**/settings?tab=storage", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await page.getByRole("button", { name: "Clear Opened Drive files" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Clear" }).click();
  const notice = page.getByRole("alert").filter({ hasText: "couldn't be cleared" });
  await expect(notice).toBeVisible();
  await notice.getByRole("button", { name: "Close" }).click();
  await expect(notice).toBeHidden();
});
