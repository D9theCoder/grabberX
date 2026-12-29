import { accountFor, chooseLook, expect, solidPng, test, withAccount } from "./helpers";

test.use({ reducedMotion: "no-preference" });

const account = "example_viewer_e2e";
const pictures = async () => {
  const picture = solidPng(1600, 1200, [90, 120, 90]);
  const name = (index: number) => `Image/18000000000000000${String(index).padStart(2, "0")}_1.png`;
  return Object.fromEntries(Array.from({ length: 80 }, (_, index) => [name(index), picture]));
};
accountFor(account, pictures);

test("the picture lands where the viewer then shows it, and the arrow keys move between tiles", async ({ page }) => {
  await page.goto(`/library/${account}`);
  const tile = page.locator("button[data-index='0']");
  await expect(tile.locator("img")).toBeVisible({ timeout: 30_000 });
  await tile.locator("img").evaluate((image: HTMLImageElement) => image.decode());
  expect(await page.evaluate(() => window.innerWidth - document.documentElement.clientWidth)).toBeGreaterThan(0);

  // The flying copy is gone within a second, so it is recorded as it appears. Its own box is where the flight ends;
  // the transform only describes the way there.
  await page.evaluate(() => {
    new MutationObserver((_, observer) => {
      const layer = document.querySelector<HTMLElement>("[data-testid=hero-layer]");
      if (!layer) return;
      document.body.dataset.landing = String(parseFloat(layer.style.left) + parseFloat(layer.style.width) / 2);
      observer.disconnect();
    }).observe(document.body, { childList: true, subtree: true });
  });
  await tile.click();
  await expect(page.locator("body")).toHaveAttribute("data-landing", /\d/);
  await expect(page.getByTestId("hero-layer")).toHaveCount(0);
  const landing = Number(await page.locator("body").getAttribute("data-landing"));
  const shown = await page.locator("[role=dialog] img[data-viewer-media]").boundingBox();
  expect(Math.abs(shown!.x + shown!.width / 2 - landing)).toBeLessThan(1);

  const dialog = page.getByRole("dialog");
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(tile).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("button[data-index='1']")).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.locator("button[data-index]:focus")).not.toHaveAttribute("data-index", "1");
  await page.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
});

for (const look of ["classic", "glass"] as const) {
  test(`the strip scrolls without bringing a thumbnail back over the picture, ${look}`, async ({ page }) => {
    // Its own: a worker that is done removes the file's account, which another may still be showing.
    const own = `example_strip_${look}`;
    // Without a graphics card the glass is drawn by the processor.
    test.slow();
    await chooseLook(page, look);
    await page.addInitScript(() => {
      // A fade that doesn't hold its end shows the thumbnail at full strength again until React takes it out.
      const fills: unknown[] = [];
      Object.assign(window, { coverFades: fills });
      const animate = Element.prototype.animate;
      Element.prototype.animate = function (keyframes, options) {
        if (this.hasAttribute("data-viewer-cover")) fills.push(typeof options === "object" ? options.fill : undefined);
        return animate.call(this, keyframes, options);
      };
    });
    await withAccount(own, await pictures(), async () => {
      await page.goto(`/library/${own}`);
      const tile = page.locator("button[data-index='0']");
      await expect(tile.locator("img")).toBeVisible({ timeout: 30_000 });
      await tile.click();
      const dialog = page.getByRole("dialog").first();
      const strip = dialog.getByRole("group", { name: "Nearby files" });
      await expect(strip).toBeVisible();
      await expect(page.getByTestId("hero-layer")).toHaveCount(0);
      const box = (await strip.boundingBox())!;
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);

      // One notch is one file.
      await page.mouse.wheel(0, 100);
      await expect(dialog).toHaveAccessibleName(/, 2 of 80$/);
      await page.waitForTimeout(600);

      const fades = () => page.evaluate(() => (window as unknown as { coverFades: unknown[] }).coverFades);
      await expect(async () => {
        for (let notch = 0; notch < 25; notch++) {
          await page.mouse.wheel(0, 30);
          await page.waitForTimeout(12);
        }
        await expect(dialog.locator("[data-viewer-cover]")).toHaveCount(0);
        await expect(dialog.locator("img[data-viewer-media]")).toBeVisible();
        // A slow PC may drop the thumbnail before the picture is there, with nothing left to fade.
        expect((await fades()).length).toBeGreaterThan(0);
      }).toPass();
      await expect(dialog).not.toHaveAccessibleName(/, 2 of 80$/);
      await expect(page).toHaveURL(/file=/);
      expect(new Set(await fades())).toEqual(new Set(["forwards"]));
    });
  });
}

test("the viewer's controls go when nobody is there, and at once when the mouse leaves the window", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(`/library/${account}`);
  await page.locator("button[data-index='0']").click();
  const header = page.locator('[data-viewer-part="header"]');
  const file = page.locator("[role=dialog] img[data-viewer-media]");
  await expect(file).toBeVisible();
  await expect(page.getByTestId("hero-layer")).toHaveCount(0);
  // It grows the last bit into its place.
  let place = "";
  await expect.poll(async () => place === (place = JSON.stringify(await file.boundingBox())), { intervals: [150] }).toBe(true);

  // With room to spare nothing lies over the file, and it stays put when the controls go.
  const strip = page.locator('[data-viewer-part="strip"]');
  const [top, shown, bottom] = [(await header.boundingBox())!, (await file.boundingBox())!, (await strip.boundingBox())!];
  expect(shown.y).toBeGreaterThanOrEqual(top.y + top.height);
  expect(shown.y + shown.height).toBeLessThanOrEqual(bottom.y);

  await page.mouse.move(640, 400);
  await expect(header).toHaveCSS("opacity", "1");
  await expect(header).toHaveCSS("opacity", "0", { timeout: 5000 });
  expect(await file.boundingBox()).toEqual(shown);

  await page.mouse.move(650, 410);
  await expect(header).toHaveCSS("opacity", "1");
  await page.evaluate(() => document.documentElement.dispatchEvent(new MouseEvent("mouseleave")));
  await expect(header).toHaveCSS("opacity", "0", { timeout: 1000 });

  // On a control they stay.
  await page.mouse.move(640, 420);
  await page.getByRole("button", { name: "Details (I)" }).hover();
  await page.waitForTimeout(3600);
  await expect(header).toHaveCSS("opacity", "1");

  // In a small window the file has all of it.
  await page.setViewportSize({ width: 800, height: 600 });
  await expect.poll(async () => Math.round((await file.boundingBox())!.height)).toBe(600);
});
