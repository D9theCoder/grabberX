import type { Locator, Page } from "@playwright/test";
import { LOOKS, chooseLook, clip, expect, flipTwice, solidPng, stored, test, visit, withAccount } from "./helpers";

/** Nothing may move unless the user moved it (docs/DESIGN.md §4.2). */
const boxOf = async (locator: Locator) => {
  const box = await locator.boundingBox();
  expect(box).not.toBeNull();
  return { x: Math.round(box!.x), y: Math.round(box!.y), width: Math.round(box!.width) };
};

test("Settings: a longer tab and a saved field move nothing, and a field refuses what it can't use", async ({ page }) => {
  // Short enough that General fits and Storage does not.
  await page.setViewportSize({ width: 1100, height: 760 });
  await page.goto("/settings");
  const tab = page.getByRole("tab", { name: "General" });
  const tabBefore = await boxOf(tab);
  await page.getByRole("tab", { name: "Storage" }).click();
  await expect(page.getByRole("heading", { level: 2, name: "On this PC" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollHeight > innerHeight)).toBe(true);
  expect(await boxOf(tab)).toEqual(tabBefore);

  await visit(page, "/settings?tab=downloads");
  await expect(page.getByText("grabberX must be running (in the tray) for updates to happen.")).toBeVisible();
  const below = page.getByRole("switch", { name: "Update quiet accounts less often" });
  const field = page.getByLabel("History retention (runs)");
  const initial = await field.inputValue();
  const before = await boxOf(below);
  const save = async (value: string) => {
    await field.fill(value);
    await field.blur();
    await expect(page.getByRole("status").filter({ hasText: "Saved" })).toBeVisible();
  };
  await save("150");
  expect(await boxOf(below)).toEqual(before);
  // Back, for the specs that share this settings file.
  await save(initial);
  await flipTwice(below);

  const list = page.getByRole("textbox", { name: "Check X accounts with a List" });
  await list.fill("https://x.com/someone");
  await list.blur();
  await expect(page.getByText("Paste a List's address, like x.com/i/lists/1234567890.")).toBeVisible();
  await list.fill("https://x.com/i/lists/1234567890");
  await list.blur();
  await expect(list).toHaveValue("1234567890");
  await list.fill("");
  await list.blur();
  await expect.poll(async () => (await stored("settings.json"))?.xList).toBe("");
});

test("a lone file: the viewer leaves the short page where it was and keeps room under the file, in every look", async ({ page }) => {
  const lowestOf = (page: Page, kind: string) => {
    const dialog = page.getByRole("dialog");
    return kind === "video" ? dialog.locator('[data-viewer-part="controls"]') : dialog.locator("img").first();
  };
  await page.setViewportSize({ width: 1280, height: 800 });
  for (const [kind, file, data] of [["video", "Video/lone-clip.webm", await clip()], ["picture", "Image/1800000000000000009_1.png", solidPng()]] as const) {
    const account = `example_lone_${kind}`;
    await withAccount(account, { [file]: data }, async () => {
      for (const look of LOOKS) {
        await chooseLook(page, look);
        await visit(page, `/library/${account}`);
        const update = page.getByRole("button", { name: "Update", exact: true });
        const before = await boxOf(update);
        await page.locator("[data-index='0']").click();
        await expect(page.locator('[data-viewer-part="stage"]')).toBeVisible();
        await expect(page.locator('[data-viewer-part="strip"]')).toHaveCount(0);
        expect(await boxOf(update), look).toEqual(before);
        const lowest = lowestOf(page, kind);
        await expect(lowest).toBeVisible();
        await expect(async () => {
          const box = (await lowest.boundingBox())!;
          expect(800 - (box.y + box.height), `${kind} in ${look}`).toBeGreaterThanOrEqual(12);
        }).toPass({ timeout: 5000 });
      }
    });
  }
});
