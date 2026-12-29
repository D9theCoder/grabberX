import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { chooseLook, expect, expectNoCrash, heading, OTHER_LOOKS, solidPng, test, visit, withAccount } from "./helpers";

// The model isn't in git: `npm run fetch:similar` gets it. Without it the page says so.
const hasModel = existsSync(resolve(__dirname, "../../../build/similar/model.onnx"));
const files = (seed: number) => Object.fromEntries([1, 2, 3, 4].map((n) => [`Image/18000000000000094${seed}${n}_1.png`, solidPng(160, 120, n < 4 ? [200, 60 + n * 8, 40] : [20, 40, 200])]));

for (const [seed, look] of (["classic", ...OTHER_LOOKS] as const).entries()) {
  test(`More like this opens from a file's menu and shows what looks like it, in ${look}`, async ({ page }) => {
    if (look !== "classic") await chooseLook(page, look);
    const account = `e2e_similar_${look}`;
    await withAccount(account, files(seed), async () => {
      await visit(page, `/library/${account}`);
      await page.locator("button[data-index]").first().click({ button: "right" });
      await page.getByRole("menuitem", { name: "More like this" }).click();
      await expect(heading(page, "More like this", 1)).toBeVisible();
      const status = page.getByRole("status").first();
      if (!hasModel) await expect(status).toContainText("doesn't have the part");
      else {
        await expect(async () => {
          await page.reload();
          await expect(status).toHaveText(/most alike first\.$/, { timeout: 1500 });
        }).toPass({ timeout: 30_000 });
        await expect(heading(page, "Most alike first", 2)).toBeVisible();
      }
      await page.screenshot({ path: test.info().outputPath("similar.png") });
      await expectNoCrash(page);
    });
  });
}
