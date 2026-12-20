import type { BrowserContext, Page } from "@playwright/test";
import { chooseGlass, chooseShadcn, expect, flipTwice, solidPng, test, accountFor, visit } from "./helpers";

/** The three desktop looks (docs/DESIGN.md §2.1). Real scrollbars, so a sideways overflow would show. */
test.use({ launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] } });

// One worker, so one test's cleanup can't remove the album another is using.
test.describe.configure({ mode: "default" });

const account = "e2e_look";
accountFor(account, async () =>
  Object.fromEntries([0, 1, 2].map((i) => [`Image/180000000000000010${i}_1.png`, solidPng(160, 120, [90, 90 + i * 40, 140])])),
);

const html = (page: Page) => page.locator("html");
/** The cookie the server reads, so its own first answer has the glass. */
const glassCookie = (context: BrowserContext, url: string) => context.addCookies([{ name: "gather-look", value: "glass", url }]);

test("Classic is the default, Liquid Glass applies at once and is remembered", async ({ page }) => {
  await page.goto("/settings");
  const look = page.getByRole("radiogroup", { name: "Look" });
  const nav = page.getByRole("navigation", { name: "Main" });
  await expect(look.getByRole("radio", { name: "Classic" })).toBeChecked();
  await expect(html(page)).not.toHaveAttribute("data-look");
  await look.getByRole("radio", { name: "Liquid Glass" }).click();
  await expect(html(page)).toHaveAttribute("data-look", "glass");
  await expect(nav).toHaveCSS("position", "fixed");
  await page.reload();
  await expect(html(page)).toHaveAttribute("data-look", "glass");
  await expect(look.getByRole("radio", { name: "Liquid Glass" })).toBeChecked();
  await look.getByRole("radio", { name: "Classic" }).click();
  await expect(html(page)).not.toHaveAttribute("data-look");
  await expect(nav).toHaveCSS("position", "sticky");
});

test("the saved look is on the page before anything is drawn", async ({ page }) => {
  await chooseGlass(page);
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (!document.body) return;
      (window as { lookAtBody?: string }).lookAtBody = document.documentElement.dataset.look ?? "classic";
      observer.disconnect();
    }).observe(document, { childList: true, subtree: true });
  });
  await page.goto("/library");
  expect(await page.evaluate(() => (window as { lookAtBody?: string }).lookAtBody)).toBe("glass");
});

test("every desktop page works in Liquid Glass without scrolling sideways", async ({ page }) => {
  await chooseGlass(page);
  for (const path of ["/", "/library", `/library/${account}`, "/library?view=favorites", "/history", "/settings"]) {
    await visit(page, path);
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    await expect(page.getByText("This page couldn't load")).toHaveCount(0);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow, path).toBeLessThanOrEqual(0);
  }
});

test("the server's first answer already has the glass controls", async ({ page, context, baseURL }) => {
  await glassCookie(context, baseURL!);
  // The server's own HTML already has them, so nothing is swapped after the page appears.
  expect(await (await page.request.get("/library")).text()).toContain("data-glass-host");
  await chooseGlass(page);
  await page.goto("/library");
  await expect(page.locator('[data-glass-host][aria-label="Sort accounts"]')).toBeVisible();
});

test("icon buttons keep their names, and removing files still asks first", async ({ page }) => {
  await chooseGlass(page);
  await page.goto("/library");
  // Updating lives in the sidebar's Updates menu now.
  await expect(page.getByRole("button", { name: /^(Updates|Checking for updates)/ })).toBeVisible();
  await visit(page, `/library/${account}`);
  await page.getByRole("button", { name: "Select", exact: true }).click();
  await page.locator("[data-index='0']").click();
  const selection = page.getByRole("toolbar", { name: "Selection" });
  await selection.getByRole("button", { name: "Delete" }).click();
  const box = page.getByRole("alertdialog");
  await expect(box).toContainText("Delete");
  await box.getByRole("button", { name: "Cancel" }).click();
  await expect(box).toHaveCount(0);
  await expect(selection).toBeVisible();
});

test("switches and menus in Liquid Glass change the setting they name", async ({ page }) => {
  await chooseGlass(page);
  await visit(page, "/settings");
  const theme = page.getByRole("radiogroup", { name: "Theme" });
  await theme.getByRole("radio", { name: "Dark" }).click();
  await expect(html(page)).toHaveAttribute("data-theme", "dark");
  await theme.getByRole("radio", { name: "System" }).click();
  await page.getByRole("tab", { name: "Downloads" }).click();
  await expect(page.getByRole("tab", { name: "Downloads" })).toHaveAttribute("aria-selected", "true");
  await flipTwice(page.getByRole("tabpanel").getByRole("switch").first());
});

test("the glass settings are there in Liquid Glass only, and are kept", async ({ page, context, baseURL }) => {
  const style = page.getByRole("radiogroup", { name: "Style" });
  await visit(page, "/settings");
  await expect(style).toHaveCount(0);

  await glassCookie(context, baseURL!);
  await chooseGlass(page);
  await visit(page, "/settings");
  const reset = page.getByRole("button", { name: "Reset" });
  const highRefresh = page.getByRole("switch", { name: "Match display refresh rate" });
  const tint = () => page.evaluate(() => document.documentElement.style.getPropertyValue("--glass-tint"));
  const standard = style.getByRole("radio", { name: "Standard" });
  await expect(standard).toBeChecked();
  await expect(highRefresh).not.toBeChecked();
  await expect(reset).toBeDisabled();

  await style.getByRole("radio", { name: "Frosted" }).click();
  const blur = page.getByRole("slider", { name: "Blur", exact: true });
  await expect(blur).toHaveValue("12");
  await page.getByRole("radio", { name: "Pink" }).click();
  await highRefresh.click();
  await expect(highRefresh).toBeChecked();
  await expect.poll(tint).toBe("#ff375f");

  // The server draws the page with the saved values, so no control moves after it appears.
  expect(await (await page.request.get("/settings")).text()).toContain('aria-checked="true" aria-label="Pink"');
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(style.getByRole("radio", { name: "Frosted" })).toBeChecked();
  await expect(page.getByRole("radio", { name: "Pink" })).toBeChecked();
  await expect(highRefresh).toBeChecked();

  await reset.click();
  await expect(standard).toBeChecked();
  await expect(blur).toHaveValue("0");
  await expect(highRefresh).not.toBeChecked();
  expect(await tint()).toBe("");
});

test("the viewer covers the floating sidebar", async ({ page }) => {
  await chooseGlass(page);
  await visit(page, `/library/${account}`);
  await page.locator("[data-index='0']").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect.poll(() => page.evaluate(() => document.elementFromPoint(60, 400)?.closest("[role=dialog]") !== null)).toBe(true);
  await page.getByRole("button", { name: "Close (Esc)" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test.describe("shadcn", () => {
  test("applies at once, is remembered, and gives the look back", async ({ page }) => {
    await visit(page, "/settings");
    const look = page.getByRole("radiogroup", { name: "Look" });
    await look.getByRole("radio", { name: "shadcn" }).click();
    await expect(html(page)).toHaveAttribute("data-look", "shadcn");
    await expect(page.locator("[data-slot=sidebar]").first()).toBeVisible();
    await page.reload();
    await expect(html(page)).toHaveAttribute("data-look", "shadcn");
    await expect(look.getByRole("radio", { name: "shadcn" })).toBeChecked();
    await look.getByRole("radio", { name: "Classic" }).click();
    await expect(html(page)).not.toHaveAttribute("data-look");
  });

  test("the server's first answer already has its controls", async ({ page, context, baseURL }) => {
    await context.addCookies([{ name: "gather-look", value: "shadcn", url: baseURL! }]);
    const body = await (await page.request.get("/library")).text();
    expect(body).toContain('data-slot="button"');
    expect(body).not.toContain("data-glass-host");
  });

  for (const theme of ["light", "dark"]) {
    test(`every desktop page works in ${theme} without scrolling sideways, narrow windows too`, async ({ page }) => {
      await chooseShadcn(page);
      await page.addInitScript((value) => localStorage.setItem("gather-theme", value), theme);
      for (const width of [1280, 720]) {
        await page.setViewportSize({ width, height: 800 });
        for (const path of ["/", "/library", `/library/${account}`, "/library?view=favorites", "/library?view=storage", "/history", "/settings", "/settings?tab=downloads", "/settings?tab=storage"]) {
          await visit(page, path);
          await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
          await expect(page.getByText("This page couldn't load")).toHaveCount(0);
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
          expect(overflow, `${path} at ${width}`).toBeLessThanOrEqual(0);
        }
      }
      // shadcn's own neutral ground, not the app's.
      const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
      expect(ground).toMatch(theme === "dark" ? /^(lab|oklch)\((2\.75|0\.145)\S* 0 0\)$/ : /^(lab|oklch)\((100|1) 0 0\)$/);
    });
  }

  test("menus, switches, tabs and questions work", async ({ page }) => {
    await chooseShadcn(page);
    await visit(page, "/settings");
    await page.getByRole("tab", { name: "Downloads" }).click();
    await flipTwice(page.getByRole("tabpanel").getByRole("switch").first());
    await visit(page, "/library");
    await page.locator(`[data-album-id="${account}"]`).click({ button: "right" });
    await expect(page.getByRole("menuitem", { name: "Open", exact: true })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await visit(page, `/library/${account}`);
    await page.getByRole("button", { name: "Select", exact: true }).click();
    await page.locator("[data-index='0']").click();
    await page.getByRole("toolbar", { name: "Selection" }).getByRole("button", { name: "Delete" }).click();
    const box = page.getByRole("alertdialog");
    await expect(box).toContainText("Delete");
    await box.getByRole("button", { name: "Cancel" }).click();
    await expect(box).toHaveCount(0);
  });
});
