import type { Page } from "@playwright/test";
import { chooseLook, expect, expectNoCrash, heading, OTHER_LOOKS, solidPng, stored, test, visit, withAccount } from "./helpers";

/** X keeps a post's time in its id: each is about 17 minutes newer than the one before it. */
const idOf = (n: number) => String(1800000000000009300n + BigInt(n) * 2n ** 32n);
const posts = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, n) => [`Image/${idOf(n)}_1.png`, solidPng(160, 120, [(40 + n * 20) % 256, 90, 140])]));
const tile = (page: Page, n: number) => page.locator(`[data-tile-id*="${idOf(n)}"]`);
const status = (page: Page) => page.getByRole("status").filter({ hasText: /new posts? from|marked as seen/ });
/** What is kept of an account's posts: which were seen, and which are favorites. */
const kept = async (account: string, what: "seenPosts" | "favorites") => JSON.stringify((await stored("gallery.json")).accounts[account]?.[what] ?? null);

/** A retry gets an account of its own: files made again under the same names count as the ones already seen. */
const named = (account: string) => `${account}_${test.info().retry}`;

// "Mark all seen" is for every account, so no other test here may run beside it, and no other spec (playwright.config.ts).
test.describe.configure({ mode: "serial" });

/** What came in before the app was first opened is never new, and neither is what an earlier test left. */
async function begin(page: Page) {
  await visit(page, "/library");
  await visit(page, "/new");
  if (await page.getByText("Nothing new", { exact: true }).isVisible()) return;
  await page.getByRole("button", { name: "Mark all seen" }).click();
  await expect(status(page)).toContainText("Everything is marked as seen.");
}

test("scrolling to the end of New marks nothing, and Mark all seen can be undone", async ({ page }) => {
  await begin(page);
  await withAccount(named("e2e_new"), posts(60), async () => {
    await visit(page, "/new");
    await expect(heading(page, "New", 1)).toBeVisible();
    await expect(page.getByRole("link", { name: "Quick sort" })).toHaveCount(0);
    await expect(status(page)).toHaveText("60 new posts from 1 account");
    await page.mouse.move(600, 400);
    const bottom = () => page.evaluate(() => Math.ceil(window.scrollY + window.innerHeight) >= document.documentElement.scrollHeight - 1 && window.scrollY > 0);
    await expect(async () => {
      await page.mouse.wheel(0, 900);
      expect(await bottom()).toBe(true);
    }).toPass();
    await expect(status(page)).toHaveText("60 new posts from 1 account");
    await visit(page, "/new");
    await expect(status(page)).toHaveText("60 new posts from 1 account");

    await page.getByRole("button", { name: "Mark all seen" }).click();
    await expect(status(page)).toContainText("Everything is marked as seen.");
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(status(page)).toHaveText("60 new posts from 1 account");
    await page.getByRole("button", { name: "Mark all seen" }).click();
    await expect(status(page)).toContainText("Everything is marked as seen.");
    await visit(page, "/new");
    await expect(page.getByText("Nothing new", { exact: true })).toBeVisible();
    await expect(status(page)).toHaveCount(0);
    await expectNoCrash(page);
  });
});

test("a post is seen once it was opened or gone to in the viewer, became a favorite, or was marked", async ({ page }) => {
  await begin(page);
  await withAccount(named("e2e_seen"), posts(7), async () => {
    await visit(page, "/new");
    await expect(status(page)).toHaveText("7 new posts from 1 account");

    // The newest is first: 6, then 5 with the arrow key.
    await tile(page, 6).click();
    await expect(status(page)).toHaveText("6 new posts from 1 account");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("ArrowRight");
    await expect(status(page)).toHaveText("5 new posts from 1 account");
    await page.keyboard.press("Escape");

    await tile(page, 4).click({ button: "right" });
    await page.getByRole("menuitem", { name: /^(Add to favorites|Favorite)/ }).click();
    await expect(status(page)).toHaveText("4 new posts from 1 account");
    await expect.poll(() => kept(named("e2e_seen"), "favorites")).toContain(idOf(4));

    await tile(page, 3).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Mark as seen" }).click();
    await expect(status(page)).toHaveText("3 new posts from 1 account");
    await tile(page, 3).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Mark as seen" })).toBeDisabled();
    await page.keyboard.press("Escape");

    // Seen posts stay in place until the page is opened again.
    await expect(tile(page, 6)).toBeVisible();
    await expect.poll(() => kept(named("e2e_seen"), "seenPosts")).toContain(idOf(3));
    await visit(page, "/new");
    await expect(status(page)).toHaveText("3 new posts from 1 account");
    for (const seen of [3, 4, 5, 6]) await expect(tile(page, seen)).toHaveCount(0);
    await expectNoCrash(page);
  });
});

test("taking a favorite away marks nothing", async ({ page }) => {
  await begin(page);
  await withAccount(named("e2e_unstar"), posts(2), async () => {
    await visit(page, "/new");
    const favorite = page.getByRole("menuitem", { name: /favorite/i });
    await tile(page, 1).click({ button: "right" });
    await favorite.click();
    await expect(status(page)).toHaveText("1 new post from 1 account");
    await expect.poll(() => kept(named("e2e_unstar"), "favorites")).toContain(idOf(1));
    await tile(page, 1).click({ button: "right" });
    await favorite.click();
    await expect.poll(() => kept(named("e2e_unstar"), "favorites")).not.toContain(idOf(1));
    await expect(status(page)).toHaveText("1 new post from 1 account");
    expect(await kept(named("e2e_unstar"), "seenPosts")).not.toContain(idOf(0));
  });
});

for (const look of ["classic", ...OTHER_LOOKS] as const) {
  test(`selected posts are marked as seen in ${look}`, async ({ page }) => {
    await chooseLook(page, look);
    await begin(page);
    await withAccount(named(`e2e_new_${look}`), posts(3), async () => {
      await visit(page, "/new");
      await expect(status(page)).toHaveText("3 new posts from 1 account");
      await tile(page, 2).click({ modifiers: ["ControlOrMeta"] });
      await tile(page, 1).click({ modifiers: ["ControlOrMeta"] });
      const mark = page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Mark as seen" });
      await mark.click();
      await expect(status(page)).toHaveText("1 new post from 1 account");
      await expect(mark).toBeDisabled();
      await expectNoCrash(page);
    });
  });
}
