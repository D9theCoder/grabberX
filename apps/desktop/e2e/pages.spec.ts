import type { Page } from "@playwright/test";
import { LOOKS, chooseLook, expect, expectNoCrash, heading, solidPng, test, visit, withAccount } from "./helpers";

/** Paths of the app with the title each must show. `ACCOUNT` is a folder made for the test. */
const PAGES = [
  ["/", "Download from an account"],
  ["/library", "Library"],
  ["/library/ACCOUNT", "ACCOUNT"],
  ["/favorites", "Favorites"],
  ["/new", "New"],
  ["/library?view=duplicates", "Duplicates"],
  ["/library?view=storage", "Storage"],
  ["/library?view=search", "Find posts"],
  ["/history", "History"],
  ["/settings", "Settings"],
  ["/settings?tab=downloads", "Settings"],
  ["/settings?tab=motion", "Settings"],
  ["/settings?tab=storage", "Settings"],
  ["/settings/videos", "Processed videos"],
] as const;

/** How far the page scrolls sideways. Tried, not measured: the space kept for the scrollbar hides a few px too many. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    window.scrollTo({ left: 9999, top: window.scrollY, behavior: "instant" });
    const moved = window.scrollX;
    window.scrollTo({ left: 0, top: window.scrollY, behavior: "instant" });
    return moved;
  });

/** Every segmented control in sight with the number of rows its choices take. */
const segmentRows = (page: Page) =>
  page.$$eval('[role="radiogroup"]', (groups) =>
    groups
      .filter((group) => (group as HTMLElement).offsetParent !== null)
      .map((group) => ({
        name: group.getAttribute("aria-label"),
        rows: new Set([...group.querySelectorAll('[role="radio"]')].map((child) => Math.round(child.getBoundingClientRect().top))).size,
      })),
  );

for (const [look, theme] of [...LOOKS.map((name) => [name, "light"] as const), ["shadcn", "dark"] as const]) {
  // Waits past hydration, so a crash thrown from a client effect has actually happened.
  test(`every page renders and never scrolls sideways, in ${look} ${theme}`, async ({ page }) => {
    test.slow();
    await chooseLook(page, look);
    await page.addInitScript((value) => localStorage.setItem("gather-theme", value), theme);
    const account = `e2e_pages_${look}_${theme}`;
    await withAccount(account, { "Image/1800000000000000001_1.png": solidPng() }, async () => {
      for (const [path, title] of PAGES) {
        await page.setViewportSize({ width: 1280, height: 820 });
        await visit(page, path.replace("ACCOUNT", account));
        await expect(heading(page, title.replace("ACCOUNT", account), 1), path).toBeVisible();
        await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
        await expectNoCrash(page);
        expect(await sideways(page), `${path} at 1280`).toBe(0);
        if (path === "/library") await expect(page.locator("main").getByRole("link", { name: /^Favorites/ })).toHaveCount(0);
        if (path === "/" && look === "classic") {
          expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight), "Download fits the window").toBeLessThanOrEqual(0);
        }
        if (look === "classic" && ["/", "/settings", "/settings?tab=downloads"].includes(path)) {
          for (const width of [640, 1024, 1440]) {
            await page.setViewportSize({ width, height: 900 });
            for (const group of await segmentRows(page)) expect(group.rows, `${group.name} at ${width} on ${path}`).toBe(1);
          }
        }
        const narrow = look === "classic" ? 390 : 720;
        await page.setViewportSize({ width: narrow, height: 844 });
        expect(await sideways(page), `${path} at ${narrow}`).toBe(0);
      }
      // Addresses that are no longer what they were: a bookmark from 1.2.0, and an album that is gone.
      await visit(page, "/settings?tab=offline");
      await expect(heading(page, "On this PC")).toBeVisible();
      await visit(page, "/library?view=album&id=000000000000");
      await expect(page.getByText("That album doesn't exist any more.")).toBeVisible();
      await expectNoCrash(page);
      if (look === "shadcn") {
        // shadcn's own neutral ground, not the app's.
        const ground = await page.evaluate(() => getComputedStyle(document.body).backgroundColor);
        expect(ground).toMatch(theme === "dark" ? /^(lab|oklch)\((2\.75|0\.145)\S* 0 0\)$/ : /^(lab|oklch)\((100|1) 0 0\)$/);
      }
    });
  });
}

test("the cookie check always answers", async ({ page }) => {
  await page.goto("/settings");
  const check = page.getByRole("button", { name: "Check cookies" });
  test.skip((await check.count()) === 0, "cookies are turned off in this profile");
  // The probe is a server action: its answer is on the page once the button is no longer busy.
  const replied = page.waitForResponse((res) => res.request().method() === "POST" && res.url().includes("/settings"));
  await check.click();
  await replied;
  await expect(check).not.toHaveAttribute("aria-busy", "true");
  // The other wordings are in the same cell, hidden.
  const verdict = page.getByText(/^(Signed in\.|Signed out of|grabberX can't read|.*cookies.*look signed out|The cookies can't|Couldn't tell)/);
  await expect(verdict.filter({ visible: true })).toHaveCount(1);
});

test("the desktop app's own Settings rows are in the first paint, and it can start with Windows", async ({ browser, baseURL }) => {
  // What tells the server to render the desktop app's rows.
  const userAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 grabberX/0.2.2 Electron/45.3.0 Safari/537.36";
  const still = await browser.newContext({ baseURL, javaScriptEnabled: false, userAgent });
  const first = await still.newPage();
  await first.goto("/settings");
  await expect(first.getByRole("button", { name: "Browse…" })).toBeVisible();
  await expect(heading(first, "Window")).toBeVisible();
  await expect(first.getByRole("button", { name: "Open the logs folder" })).toBeVisible();
  await still.close();

  const context = await browser.newContext({ baseURL, userAgent });
  const page = await context.newPage();
  await page.addInitScript(() => {
    let on = false;
    Object.assign(window, {
      gatherShell: {
        startsWithWindows: async () => on,
        setStartWithWindows: async (next: boolean) => (on = next),
        setTheme: async () => {},
        getScreenRate: async () => 60,
        onScreenRate: () => () => {},
        getUpdateState: async () => ({ state: "unavailable" }),
        onUpdateState: () => () => {},
      },
    });
  });
  await page.goto("/settings");
  const toggle = page.getByRole("switch", { name: "Start grabberX with Windows" });
  await expect(toggle).not.toBeChecked();
  await toggle.click();
  await expect(toggle).toBeChecked();
  await context.close();
});
