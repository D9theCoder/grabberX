import { chooseLook, expect, expectNoCrash, heading, OTHER_LOOKS, stored, test, visit } from "./helpers";

test("Save captions can be turned off, and Get captions says what is left to read", async ({ page }) => {
  await visit(page, "/settings?tab=downloads");
  const box = page.getByRole("switch", { name: "Save captions" });
  await expect(box).toBeChecked();
  await box.click();
  await expect.poll(async () => JSON.stringify(await stored("settings.json"))).toContain('"saveCaptions":false');
  await box.click();
  await expect.poll(async () => JSON.stringify(await stored("settings.json"))).toContain('"saveCaptions":true');
  await expect(page.getByText(/accounts? to read\.|Every account was read\./)).toBeVisible();
  await expectNoCrash(page);
});

for (const look of OTHER_LOOKS) {
  test(`the caption settings are there in ${look}`, async ({ page }) => {
    await chooseLook(page, look);
    await visit(page, "/settings?tab=downloads");
    await expect(page.getByRole("switch", { name: "Save captions" })).toBeVisible();
    await expect(page.getByRole("button", { name: "Get captions" })).toBeVisible();
    await page.getByRole("button", { name: "Get captions" }).scrollIntoViewIfNeeded();
    await page.screenshot({ path: test.info().outputPath("captions.png") });
    await expect(heading(page, "Captions")).toBeVisible();
    await expectNoCrash(page);
  });
}
