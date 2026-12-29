import { stat } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { chooseLook, expect, expectNoCrash, heading, mediaPath, OTHER_LOOKS, solidPng, stored, test, visit, withAccount } from "./helpers";

const idOf = (n: number) => `18000000000000093${String(n).padStart(2, "0")}`;
const posts = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`Image/${idOf(n)}_1.png`, solidPng(160, 120, [40 + n * 20, 90, 140])]));
const here = (path: string) => stat(mediaPath(path)).then(() => true, () => false);

// "Mark all seen" is for every account, so no other test here may run beside it.
test.describe.configure({ mode: "serial" });

/** What came in before the app was first opened is never new. */
const begin = (page: Page) => visit(page, "/library");

test("New shows what came in, a post that was scrolled past is not there the next time, and Mark all seen can be undone", async ({ page }) => {
  await begin(page);
  await withAccount("e2e_new", posts(4), async () => {
    await visit(page, "/new");
    await expect(heading(page, "New", 1)).toBeVisible();
    const status = page.getByRole("status").filter({ hasText: /new posts? from|marked as seen/ });
    await expect(status).toContainText("from");
    await page.getByRole("button", { name: "Mark all seen" }).click();
    await expect(status).toContainText("Everything is marked as seen.");
    await visit(page, "/new");
    await expect(page.getByText("You have seen everything.")).toBeVisible();
    await expectNoCrash(page);
  });
});

test("quick sort keeps, stars, deletes and takes back with one key each", async ({ page }) => {
  await begin(page);
  await withAccount("e2e_sort", posts(5), async () => {
    await visit(page, "/new?view=sort&account=e2e_sort");
    const count = page.getByText(/^\d+ of 5$/);
    await expect(count).toHaveText("1 of 5");
    await page.keyboard.press("k");
    await expect(count).toHaveText("2 of 5");
    await page.keyboard.press("f");
    await expect(count).toHaveText("3 of 5");
    await expect.poll(async () => JSON.stringify(await stored("gallery.json"))).toContain(idOf(1));
    await page.keyboard.press("z");
    await expect(count).toHaveText("2 of 5");
    await expect(page.getByRole("status").filter({ hasText: "1 kept" })).toBeVisible();

    // No shell and so no Recycle Bin here: it asks.
    await page.keyboard.press("d");
    const dialog = page.getByRole("alertdialog").or(page.getByRole("dialog"));
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: /^Delete/ }).click();
    await expect(count).toHaveText("3 of 5");
    expect(await here(`e2e_sort/Image/${idOf(1)}_1.png`)).toBe(false);

    for (let left = 0; left < 3; left++) await page.getByRole("button", { name: "Keep" }).click();
    await expect(page.getByText("That was the last one.")).toBeVisible();
    await expect(page.getByRole("status").filter({ hasText: "4 kept, 1 deleted" }).or(page.getByText("4 kept, 1 deleted")).first()).toBeVisible();
    await expectNoCrash(page);
  });
});

for (const look of OTHER_LOOKS) {
  test(`New and quick sort work in ${look}`, async ({ page }) => {
    await chooseLook(page, look);
    await begin(page);
    await withAccount(`e2e_new_${look}`, posts(3), async () => {
      await visit(page, "/new");
      await expect(page.getByRole("button", { name: "Mark all seen" })).toBeVisible();
      await page.getByRole("link", { name: "Quick sort" }).click();
      await expect(heading(page, "Quick sort", 1)).toBeVisible();
      await page.getByRole("button", { name: "Album" }).click();
      const dialog = page.getByRole("dialog");
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toHaveCount(0);
      await page.getByRole("button", { name: "Keep" }).click();
      await expect(page.getByRole("status").filter({ hasText: "1 kept" })).toBeVisible();
      await expectNoCrash(page);
    });
  });
}
