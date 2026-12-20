import type { Locator, Page } from "@playwright/test";
import { rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { join } from "node:path";
import { clip, expect, flipTwice, makeAccount, mediaPath, removeAccount, solidPng, stored, test, accountFor, visit } from "./helpers";

/**
 * Every page must render without the client-side error boundary: the app's own crash screen (`src/app/error.tsx`), or
 * Next's fallback, which replaces <html> with id="__next_error__". Checking both catches crashes that never show up in
 * the server-rendered HTML.
 */
async function expectNoCrash(page: Page) {
  await expect(page.locator("html#__next_error__")).toHaveCount(0);
  await expect(page.getByText("This page hit a problem")).toHaveCount(0);
}

const heading = (page: Page, name: string | RegExp, level = 2) => page.getByRole("heading", { level, name });

for (const [path, title] of [
  ["/", "Download from an account"],
  ["/library", "Library"],
  ["/library?view=favorites", "Favorites"],
  ["/library?view=duplicates", "Duplicates"],
  ["/library?view=storage", "Storage"],
  ["/library?view=search", "Find posts"],
  ["/history", "History"],
  ["/settings", "Settings"],
  ["/settings/videos", "Processed videos"],
] as const) {
  // Waits past hydration so a crash thrown from a client effect has actually happened.
  test(`${path} renders without a client error`, async ({ page }) => {
    await visit(page, path);
    await expect(heading(page, title, 1)).toBeVisible();
    await expectNoCrash(page);
  });
}

test("no page scrolls sideways at 390 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  for (const path of ["/", "/library", "/history", "/settings"]) {
    await visit(page, path);
    // A single wide element (the old top-bar link, a segmented control) pushes the whole page sideways on a phone.
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `${path} is wider than the viewport`).toBeLessThanOrEqual(0);
  }
});

test("the automatic updates group saves its switch without a client error", async ({ page }) => {
  await page.goto("/settings?tab=downloads");
  await expect(heading(page, "Automatic updates")).toBeVisible();
  await expect(page.getByText("grabberX must be running (in the tray) for updates to happen.")).toBeVisible();
  // Off again afterwards, so the shared settings file keeps automatic updates off for every other test.
  const toggle = page.getByRole("switch", { name: "Update on a schedule" });
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await flipTwice(toggle);
});

test("the offline copies in Settings save without a client error", async ({ page }) => {
  // The address up to 1.2.0, which a bookmark may still hold.
  await page.goto("/settings?tab=offline");
  await expect(heading(page, "Offline copies on phones")).toBeVisible();
  await flipTwice(page.getByRole("switch", { name: "Make offline copies for phones" }));

  const radio = (group: string, name: string) => page.getByRole("radiogroup", { name: group }).getByRole("radio", { name });
  await page.getByRole("button", { name: "Show what phones save" }).click();
  await page.getByRole("button", { name: "Show more options" }).click();
  await radio("Accounts to include", "Selected").click();
  await radio("Accounts to include", "All accounts").click();
  // Exercise the selection, quality and media-kind controls and restore the defaults.
  await radio("Files per account", "200").click();
  await expect(page.getByLabel("Newest files per account")).toBeVisible();
  await radio("Files per account", "All").click();
  for (const quality of ["Compact", "Very high"]) {
    await radio("Offline copy quality", quality).click();
    await expect(radio("Offline copy quality", quality)).toBeChecked();
  }
  await flipTwice(page.getByRole("switch", { name: "Include videos" }));
});

test.describe("Google Drive settings", () => {
  // Both turn the one Drive switch on and off.
  test.describe.configure({ mode: "serial" });

  /** Opens Drive settings in `look` and waits for its document attribute. */
  const gotoLook = async (page: Page, look: "classic" | "glass" | "shadcn") => {
    await page.addInitScript((choice) => localStorage.setItem("gather-look", choice), look);
    await page.goto("/settings?tab=drive");
    if (look === "classic") await expect(page.locator("html")).not.toHaveAttribute("data-look");
    else await expect(page.locator("html")).toHaveAttribute("data-look", look);
  };

  /** The look is applied once the page runs, and a click on the switch it replaces is lost. */
  const turnOn = (page: Page, toggle: Locator) =>
    expect(async () => {
      await expect(toggle).toBeEnabled({ timeout: 15_000 });
      if ((await toggle.getAttribute("aria-checked")) === "false") await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "true", { timeout: 15_000 });
      // The kit switch flips aria-checked optimistically; wait until the Server Action actually commits enabled=true.
      await expect(heading(page, /Google account/i)).toBeVisible({ timeout: 15_000 });
      await expect(toggle).toBeEnabled({ timeout: 15_000 });
    }).toPass({ timeout: 30_000 });

  /** Waits for the Server Action to commit enabled=false, never returning on an optimistic switch flip. */
  const turnOff = (page: Page, toggle: Locator) =>
    expect(async () => {
      await expect(toggle).toBeEnabled({ timeout: 15_000 });
      if ((await toggle.getAttribute("aria-checked")) === "true") await toggle.click();
      await expect(toggle).toHaveAttribute("aria-checked", "false", { timeout: 15_000 });
      await expect(heading(page, /Google account/i)).toBeHidden({ timeout: 15_000 });
      await expect(toggle).toBeEnabled({ timeout: 15_000 });
    }).toPass({ timeout: 30_000 });

  /** Restores Drive to off even if a test fails partway through, so serial retries start clean. */
  test.afterEach(async ({ page }) => {
    const toggle = page.getByRole("switch", { name: "Sync selected accounts to Google Drive" });
    if (!(await toggle.isVisible().catch(() => false))) return;
    const on =
      (await toggle.getAttribute("aria-checked").catch(() => null)) === "true" ||
      (await heading(page, /Google account/i).isVisible().catch(() => false));
    if (!on) return;
    await turnOff(page, toggle).catch(() => {});
  });

  test("the experimental Google Drive tab saves in both Classic and Liquid Glass without a client error", async ({ page }) => {
    for (const look of ["classic", "glass"] as const) {
      await gotoLook(page, look);
      await expect(heading(page, "Google Drive")).toBeVisible();
      await expect(page.getByText("Experimental", { exact: true })).toBeVisible();

      const toggle = page.getByRole("switch", { name: "Sync selected accounts to Google Drive" });
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await turnOn(page, toggle);
      for (const name of [/Google account/i, /Accounts to sync/i, /Local cache/i, /Encryption/i]) {
        await expect(heading(page, name)).toBeVisible();
      }
      await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
      await expect(page.getByRole("switch", { name: "Encrypt uploads" })).toHaveAttribute("aria-checked", "true");
      // The key is made once; the second look finds it and only shows it.
      const create = page.getByRole("button", { name: "Create key" });
      if (await create.isVisible()) await create.click();
      else await page.getByRole("button", { name: "Show", exact: true }).click();
      await expect(page.locator("[data-recovery-key]")).toHaveText(/^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/);
      await page.getByRole("button", { name: "Enter a key" }).click();
      await page.getByRole("textbox", { name: "Key to add" }).fill("not a key");
      await page.getByRole("button", { name: "Add key" }).click();
      await expect(page.getByText("That recovery key isn't right. Check it and try again.")).toBeVisible();

      // Restore off by default so other tests never run Drive code.
      await turnOff(page, toggle);
      await expectNoCrash(page);
    }
  });

  test("accounts to sync are only marked until Save, in every look", async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    const accounts = ["example_drive_a", "example_drive_b", "example_drive_c", "example_drive_d"];
    const colours: [number, number, number][] = [[200, 90, 90], [90, 160, 90], [90, 110, 200], [190, 160, 70]];
    for (const [index, account] of accounts.entries()) {
      await makeAccount(account, { "Image/1800000000000000001_1.png": solidPng(160, 120, colours[index]) });
    }
    try {
      for (const look of ["classic", "glass", "shadcn"] as const) {
        await gotoLook(page, look);
        const toggle = page.getByRole("switch", { name: "Sync selected accounts to Google Drive" });
        await turnOn(page, toggle);

        const open = page.getByRole("button", { name: "Choose…" });
        const dialog = page.getByRole("dialog");
        const openPicker = () =>
          expect(async () => {
            if (!(await dialog.isVisible())) await open.click();
            await expect(dialog).toBeVisible({ timeout: 3000 });
          }).toPass();
        const box = (account: string) => dialog.getByRole("listitem").filter({ hasText: account }).getByRole("checkbox");
        // If an earlier attempt failed after saving accounts, start this retry from zero chosen.
        if (testInfo.retry > 0 && look === "classic" && !(await page.getByText(/^0 of \d+ chosen$/).isVisible())) {
          await openPicker();
          await dialog.getByRole("button", { name: "Clear" }).click();
          await dialog.getByRole("button", { name: "Save" }).click();
          await expect(dialog).toBeHidden({ timeout: 20_000 });
          await expect(page.getByText(/^0 of \d+ chosen$/)).toBeVisible();
        }
        await openPicker();
        await expect(dialog.getByRole("listitem").filter({ hasText: accounts[0] }).locator("img")).toBeVisible({ timeout: 20_000 });
        const left = await Promise.all(accounts.map(async (account) => (await dialog.getByRole("listitem").filter({ hasText: account }).boundingBox())!));
        expect(new Set(left.map((place) => Math.round(place.x))).size, "three across").toBeLessThanOrEqual(3);
        const list = dialog.locator("[data-check-list]");
        const horizontal = await list.evaluate((el) => {
          el.scrollLeft = 50;
          return { overflowX: getComputedStyle(el).overflowX, scrollLeft: el.scrollLeft, scrollWidth: el.scrollWidth, clientWidth: el.clientWidth };
        });
        expect(horizontal.overflowX, `overflow-x in ${look}`).toBe("hidden");
        expect(horizontal.scrollWidth, `no horizontal overflow in ${look}`).toBeLessThanOrEqual(horizontal.clientWidth);
        expect(horizontal.scrollLeft, `cannot scroll sideways in ${look}`).toBe(0);
        await dialog.getByRole("button", { name: "Clear" }).click();
        await box(accounts[0]!).click();
        await expect(box(accounts[0]!)).toBeChecked();
        await expect(dialog.getByText(/^1 of \d+ chosen$/)).toBeVisible();
        if (process.env.PW_SHOTS) await page.screenshot({ path: `${process.env.PW_SHOTS}/picker-${look}.png` });
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByText(/^0 of \d+ chosen$/)).toBeVisible();

        // The ticks that were cancelled are gone; the ones that are saved come back.
        await openPicker();
        await expect(box(accounts[0]!)).not.toBeChecked();
        await box(accounts[1]!).click();
        await expect(box(accounts[1]!)).toBeChecked();
        await box(accounts[3]!).click();
        await expect(box(accounts[3]!)).toBeChecked();
        await expect(dialog.getByText(/^2 of \d+ chosen$/)).toBeVisible();
        await dialog.getByRole("button", { name: "Save" }).click();
        await expect(dialog).toBeHidden({ timeout: 20_000 });
        await expect(page.getByText(/^2 of \d+ chosen$/)).toBeVisible();
        await openPicker();
        await expect(box(accounts[3]!)).toBeChecked();
        await dialog.getByRole("button", { name: "Clear" }).click();
        await expect(dialog.getByText(/^0 of \d+ chosen$/)).toBeVisible();
        await dialog.getByRole("button", { name: "Save" }).click();
        await expect(dialog).toBeHidden({ timeout: 20_000 });
        await expect(page.getByText(/^0 of \d+ chosen$/)).toBeVisible();

        const about = page.getByRole("button", { name: "About Accounts to sync" });
        await about.hover();
        await expect(page.getByText(/archive\.sqlite3 is never uploaded/)).toBeVisible();
        if (process.env.PW_SHOTS) await page.screenshot({ path: `${process.env.PW_SHOTS}/info-${look}.png` });
        await page.mouse.move(0, 0);

        await turnOff(page, toggle);
        await expectNoCrash(page);
      }
    } finally {
      for (const account of accounts) await removeAccount(account);
    }
  });

  test("the sync status shows the progress, pauses and resumes, and moves nothing below it", async ({ page }) => {
    test.skip(Boolean(process.env.E2E_BASE_URL), "needs the stand-in for Google Drive");
    test.setTimeout(120_000);
    const account = "example_drive_sync";
    await makeAccount(account, Object.fromEntries(Array.from({ length: 44 }, (_, n) => [`Image/18000000000000000${10 + n}_1.png`, solidPng(60 + n, 40)])));
    const signIn = join(process.env.GATHER_HOME!, "drive-auth.json");
    const drive = await startSlowDrive();
    try {
      await writeFile(signIn, JSON.stringify({ clientId: "e2e", accessToken: "e2e", refreshToken: "e2e", expiresAt: Date.now() + 3_600_000, expired: false }));
      for (const look of ["classic", "glass", "shadcn"] as const) {
        await gotoLook(page, look);
        const toggle = page.getByRole("switch", { name: "Sync selected accounts to Google Drive" });
        await turnOn(page, toggle);
        const create = page.getByRole("button", { name: "Create key" });
        const pause = page.getByRole("button", { name: "Pause", exact: true });
        await expect(pause).toBeVisible();
        // Nothing is uploaded until the recovery key is marked as saved. An earlier test may have made the key already.
        if (look === "classic") {
          const saved = page.getByRole("button", { name: "I saved it" });
          await create.or(page.getByRole("button", { name: "Show", exact: true })).click();
          await saved.click();
          await expect(saved).toBeHidden();
        }
        if (look === "classic") {
          const open = page.getByRole("button", { name: "Choose…" });
          const dialog = page.getByRole("dialog");
          await expect(async () => {
            await expect(open).toBeEnabled({ timeout: 15_000 });
            if (!(await dialog.isVisible())) await open.click();
            await expect(dialog).toBeVisible({ timeout: 5000 });
          }).toPass({ timeout: 30_000 });
          await dialog.getByRole("button", { name: "Clear" }).click();
          const check = dialog.getByRole("listitem").filter({ hasText: account }).getByRole("checkbox");
          await check.click();
          await expect(check).toBeChecked();
          await dialog.getByRole("button", { name: "Save" }).click();
          await expect(dialog).toBeHidden({ timeout: 20_000 });
        } else await page.getByRole("button", { name: "Sync now" }).click();

        const below = async () => Math.round((await heading(page, "Google account").boundingBox())!.y + (await page.evaluate(() => window.scrollY)));
        const bar = page.getByRole("progressbar", { name: "Files uploaded" });
        const shot = async (name: string) => {
          if (!process.env.PW_SHOTS) return;
          await toggle.scrollIntoViewIfNeeded();
          await page.screenshot({ path: `${process.env.PW_SHOTS}/status-${name}-${look}.png` });
        };
        await expect(page.getByText(`Syncing ${account}`)).toBeVisible({ timeout: 15_000 });
        await expect(bar).toBeVisible();
        await expect(page.getByText(/_1\.png \(\+\d more\)$/)).toBeVisible();
        await expect(page.getByText(/^\d+ of 44 files · \d+%$/)).toBeVisible();
        const place = await below();
        await shot("syncing");

        await pause.click();
        await expect(page.getByText("Paused", { exact: true })).toBeVisible();
        await expect(bar).toBeHidden();
        await expect(page.getByRole("button", { name: "Sync now" })).toBeDisabled();
        expect(await below()).toBe(place);
        await shot("paused");

        await page.getByRole("button", { name: "Resume", exact: true }).click();
        await expect(page.getByText(`Syncing ${account}`)).toBeVisible({ timeout: 15_000 });
        await expect(page.getByText("Up to date", { exact: true })).toBeVisible({ timeout: 30_000 });
        expect(await below()).toBe(place);
        await shot("done");
        await expectNoCrash(page);
      }
      const toggle = page.getByRole("switch", { name: "Sync selected accounts to Google Drive" });
      await turnOff(page, toggle);
    } finally {
      await rm(signIn, { force: true });
      drive.closeAllConnections();
      drive.close();
      await removeAccount(account);
    }
  });
});

/** Takes every upload after a moment, and forgets it: a listing is always empty, so each pass has everything to send. */
async function startSlowDrive(): Promise<Server> {
  const folder = { id: "folder", mimeType: "application/vnd.google-apps.folder" };
  const server = createServer((req, res) => {
    const upload = req.url!.startsWith("/upload/");
    const listing = req.method === "GET" && /^\/drive\/v3\/files\?/.test(req.url!);
    req.resume().on("end", () => {
      setTimeout(
        () => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(listing ? { files: [] } : upload ? { id: "file", name: "x" } : folder)),
        upload ? 600 : 0,
      );
    });
  });
  const { port } = new URL(process.env.GATHER_DRIVE_API_BASE!);
  await new Promise<void>((resolve) => server.listen(Number(port), "127.0.0.1", resolve));
  return server;
}

test("library rows fill in their stats instead of staying on the spinner", async ({ page }) => {
  const account = "example_rows_e2e";
  await makeAccount(account, { "Image/1800000000000000001_1.png": solidPng() });
  try {
    await page.addInitScript(() => localStorage.setItem("grabberx.library", JSON.stringify({ view: "table" })));
    await page.goto("/library");
    await expect(heading(page, "Library", 1)).toBeVisible();
    // Every size cell resolves from "…" to a formatted size once the folder has been read.
    const row = page.getByRole("row").filter({ hasText: account });
    await expect(row).toBeVisible();
    await expect(row.getByRole("cell", { name: /^[\d.,]+ (B|KB|MB|GB)$/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("cell", { name: "…" })).toHaveCount(0, { timeout: 30_000 });
  } finally {
    await removeAccount(account);
  }
});

test("library covers go 2, 4 or 6 across, and Ctrl+wheel over them steps the count", async ({ page }) => {
  const accounts = ["e2e_covers_a", "e2e_covers_b", "e2e_covers_c"];
  for (const account of accounts) await makeAccount(account, { "Image/1800000000000000001_1.png": solidPng() });
  try {
    await page.addInitScript(() => localStorage.setItem("grabberx.library", JSON.stringify({ view: "covers", columns: "4" })));
    await page.goto("/library");
    await expect(heading(page, "Library", 1)).toBeVisible();
    const grid = page.locator("ul:has([data-album-id])");
    const across = () => grid.evaluate((element) => getComputedStyle(element).gridTemplateColumns.split(" ").length);
    await expect.poll(across).toBe(4);
    await grid.hover();
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, 120);
    await page.keyboard.up("Control");
    await expect.poll(across).toBe(6);
    const saved = () => page.evaluate(() => (JSON.parse(localStorage.getItem("grabberx.library") ?? "{}") as { columns?: string }).columns);
    await expect.poll(saved).toBe("6");
    await expectNoCrash(page);
  } finally {
    for (const account of accounts) await removeAccount(account);
  }
});

test("the Download page lists the library's accounts and fills the form from one", async ({ page }) => {
  // Short enough to be an X handle: a folder with no recorded site keeps the site already chosen.
  const account = "e2e_recent";
  await makeAccount(account, { "Image/1800000000000000001_1.png": solidPng() });
  try {
    await visit(page, "/");
    // Other specs add accounts of their own, so look this one up by typing rather than by its place in Recent.
    const field = page.getByRole("combobox", { name: "Account" });
    await field.fill("e2e_rec");
    await page.getByRole("option", { name: new RegExp(account) }).click();
    await expect(field).toHaveValue(account);
    await expect(page.getByText(/On disk · 1 file/)).toBeVisible();
  } finally {
    await removeAccount(account);
  }
});

test("the cookie warning renders without a client error", async ({ page }) => {
  await page.goto("/settings");
  const check = page.getByRole("button", { name: "Check cookies" });
  test.skip((await check.count()) === 0, "cookies are turned off in this profile");
  // The probe is a server action; wait for its POST and for the button to leave its busy state,
  // otherwise the notice may not have rendered yet.
  const replied = page.waitForResponse((res) => res.request().method() === "POST" && res.url().includes("/settings"));
  await check.click();
  await replied;
  await expect(check).not.toHaveAttribute("aria-busy", "true");
  // A pressed check always answers, whatever it found. The other wordings are in the same cell, hidden.
  const verdict = page.getByText(/^(Signed in\.|Signed out of|grabberX can't read|.*cookies.*look signed out|The cookies can't|Couldn't tell)/);
  await expect(verdict.filter({ visible: true })).toHaveCount(1);
  // A readable browser with a signed-in site shows no warning at all; either outcome is healthy.
  const warning = page.getByText(/can't read .*cookies|look signed out/).filter({ visible: true });
  if ((await warning.count()) === 0) test.skip(true, "this browser's cookies are readable and signed in");
  await expect(warning.first()).toBeVisible();
});

test.describe("media gallery", () => {
  // Generated files only. One worker creates and removes the fixture; parallel workers would delete it under each other.
  const account = "example_gallery_e2e";
  const video = "Video/1800000000000009999_1.mp4";
  test.describe.configure({ mode: "serial" });
  accountFor(account, async () => ({
    ...Object.fromEntries(
      Array.from({ length: 12 }, (_, index) => [
        `Image/2025/${BigInt("1800000000000000000") + BigInt(index)}_1.png`,
        solidPng(120 + (index % 7) * 40, 120 + (index % 5) * 40, [90, 90 + index, 140]),
      ]),
    ),
    [video]: Buffer.alloc(2048, 7),
  }));

  test("the file route supports ranges and refuses anything outside the account", async ({ request }) => {
    const url = `/api/media?account=${account}&path=${video}`;
    const partial = await request.get(url, { headers: { range: "bytes=0-99" } });
    expect(partial.status()).toBe(206);
    expect(partial.headers()["content-range"]).toBe("bytes 0-99/2048");
    expect((await partial.body()).length).toBe(100);
    expect((await request.get(url, { headers: { range: "bytes=5000-" } })).status()).toBe(416);
    for (const target of [
      `account=${account}&path=../${account}/${video}`,
      `account=${account}&path=${encodeURIComponent("C:/Windows/win.ini")}`,
      `account=src&path=package.json`,
      `account=${account}&path=archive.sqlite3`,
    ]) {
      const response = await request.get(`/api/media?${target}`);
      expect(response.status(), target).toBeGreaterThanOrEqual(400);
      expect(response.headers()["content-type"]).not.toContain("image");
    }
  });

  test("arrow keys move between tiles and Enter opens the lightbox", async ({ page }) => {
    await page.goto(`/library/${account}`);
    await page.locator("button[data-index]").first().focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.locator("button[data-index='1']")).toBeFocused();
    await page.keyboard.press("ArrowDown");
    await expect(page.locator("button[data-index]:focus")).not.toHaveAttribute("data-index", "1");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.locator("button[data-index]:focus")).toHaveCount(1);
  });
});

test("the theme switch in the sidebar flips the page and remembers the choice", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/history");
  const html = page.locator("html");
  await expect(html).toHaveAttribute("data-theme", "light");
  await page.getByRole("button", { name: "Switch to dark mode" }).click();
  await expect(html).toHaveAttribute("data-theme", "dark");
  // The switch cross-fades; the new colors are in place once the transition settles.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).backgroundColor)).toBe("rgb(28, 28, 30)");
  await page.reload();
  await expect(html).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Switch to light mode" }).click();
  await expect(html).toHaveAttribute("data-theme", "light");
});

test("the app menu replaces the browser menu, except in text fields", async ({ page }) => {
  await page.goto("/history");
  await page.getByRole("heading", { level: 1 }).click({ button: "right" });
  const menu = page.getByRole("menu", { name: "Page" });
  await expect(menu.getByRole("menuitem", { name: "Refresh" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(menu).toHaveCount(0);
});

test("the Download page fits a 1280 x 820 window without scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await visit(page, "/");
  expect(await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight)).toBeLessThanOrEqual(0);
});

test("the task bubble counts running and queued runs and lists them", async ({ page }) => {
  const task = (id: string, status: string, position: number, live: { percent?: number; bytesPerSec?: number } = {}) => ({
    id,
    folder: id.split("_")[1],
    site: "x",
    status,
    step: "images",
    stepIndex: 0,
    steps: 2,
    saved: status === "running" ? 12 : 0,
    failed: 0,
    simulate: false,
    scheduled: false,
    position,
    ...live,
  });
  // Two live runs, each with its own estimate and speed, plus one waiting.
  let tasks = [
    task("2026-11-12T10-00-01_alpha", "running", 0, { percent: 42, bytesPerSec: 2.5 * 1024 * 1024 }),
    task("2026-11-12T10-00-03_gamma", "running", 0, { bytesPerSec: 800 * 1024 }),
    task("2026-11-12T10-00-02_beta", "queued", 1),
  ];
  await page.route("**/api/runs", (route) => route.fulfill({ json: { tasks } }));
  await page.goto("/");
  const bubble = page.getByRole("button", { name: "Tasks: 2 running, 1 queued" });
  await expect(bubble).toHaveText("2 running, 1 queued", { useInnerText: true });
  await bubble.click();
  const panel = page.getByRole("region", { name: "Tasks" });
  await expect(panel.getByRole("link", { name: /alpha/ })).toHaveAttribute("href", "/history/2026-11-12T10-00-01_alpha");
  await expect(panel.getByText("Images 1/2 · 12 saved · ~42% · 2.5 MB/s")).toBeVisible();
  await expect(panel.getByText("Images 1/2 · 12 saved · 800 KB/s")).toBeVisible();
  await expect(panel.getByText("#1 in line")).toBeVisible();
  await expect(panel.getByRole("button", { name: "Cancel beta" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(bubble).toBeFocused();

  tasks = [];
  await page.evaluate(() => window.dispatchEvent(new Event("gather-runs-changed")));
  await expect(page.getByRole("button", { name: /^Tasks/ })).toHaveCount(0);
});

test("the Download page shows a live progress event: bar, speed, size and time left", async ({ page }) => {
  const account = "e2e_progress";
  const runId = `2026-11-12T10-00-00_${account}`;

  // The Download click goes to the real server, but with the account emptied, so startRun refuses it and
  // nothing is queued. Its refusal is then rewritten into a success for a run that only exists in this test.
  // Any request the rewrite cannot make safe is aborted, so a format change fails the test instead of downloading.
  await page.route("**/*", async (route) => {
    const request = route.request();
    const body = request.postData() ?? "";
    if (request.method() !== "POST" || !request.headers()["next-action"] || !body.includes(account)) {
      return route.fallback();
    }
    const pattern = `"account":"${account}"`;
    if (!body.includes(pattern)) return route.abort();
    const response = await route.fetch({ postData: body.split(pattern).join('"account":""') });
    const text = await response.text();
    if (!body.includes('"media"')) return route.fulfill({ response, body: text });
    const refusal = /\{"ok":false,"error":"(?:[^"\\]|\\.)*"\}/;
    if (!refusal.test(text)) return route.abort();
    const success = JSON.stringify({ ok: true, data: { runId, position: 0 } });
    return route.fulfill({ response, body: text.replace(refusal, success) });
  });

  const run = {
    id: runId,
    spec: {
      site: "x",
      account,
      media: "all",
      layout: { kind: "byType" },
      simulate: false,
      advanced: { imageSize: "orig", retweets: false, replies: false, writeMetadata: false, noSkip: false, cookies: { browser: "firefox" } },
    },
    steps: [{ label: "images", argv: [] }, { label: "videos", argv: [] }],
    status: "running",
    stepIndex: 0,
    counts: { saved: 400, skipped: 20, failed: 0 },
    startedAt: new Date(Date.now() - 60_000).toISOString(),
  };
  const progress = { bytes: 150 * 1024 * 1024, bytesPerSec: 3 * 1024 * 1024, itemsPerSec: 2, total: 1000, processed: 420, etaSeconds: 300 };
  const events = [{ t: "run", run }, { t: "progress", progress }];
  await page.route(`**/api/runs/${encodeURIComponent(runId)}/events`, (route) =>
    route.fulfill({
      headers: { "Content-Type": "text/event-stream", "Cache-Control": "no-store" },
      body: ["retry: 60000", ...events.map((event) => `data: ${JSON.stringify(event)}`), ""].join("\n\n"),
    }),
  );

  await page.goto("/");
  await expect(heading(page, "Download from an account", 1)).toBeVisible();
  // Without the exe the form disables Download, as on the CI runner; the task bubble test still covers progress there.
  test.skip(await page.getByText(/gallery-dl wasn.t found at/).isVisible(), "gallery-dl is not installed on this machine");
  await page.getByRole("combobox", { name: "Account" }).fill(account);
  await page.getByRole("button", { name: "Download", exact: true }).click();

  const panel = page.getByRole("region", { name: "Current run" });
  await expect(panel.getByRole("progressbar", { name: "Estimated progress" })).toHaveAttribute("aria-valuenow", "42");
  await expect(panel.getByText("About 42% · 420 of ~1,000 posts")).toBeVisible();
  await expect(panel.getByText("3 MB/s · 150 MB downloaded · about 5 min left")).toBeVisible();
  await expectNoCrash(page);
  // The cookie check runs beside the Download request and may still be in flight.
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test("every segmented control fits one row from 640 px", async ({ page }) => {
  const rowsOf = () =>
    page.$$eval('[role="radiogroup"]', (groups) =>
      groups
        .filter((group) => (group as HTMLElement).offsetParent !== null)
        .map((group) => {
          const boxes = [...group.querySelectorAll('[role="radio"]')].map((child) => child.getBoundingClientRect());
          return { name: group.getAttribute("aria-label"), rows: new Set(boxes.map((box) => Math.round(box.top))).size };
        }),
    );
  for (const path of ["/", "/settings", "/settings?tab=downloads", "/settings?tab=storage"]) {
    for (const width of [640, 1024, 1280, 1440]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(path);
      await page.locator('[role="radiogroup"]:visible').first().waitFor();
      for (const group of await rowsOf()) expect(group.rows, `${group.name} at ${width} px on ${path}`).toBe(1);
    }
  }
});

test("parallel downloads are offered only where the site and the account's folders allow them", async ({ page }) => {
  const account = "example-parallel-e2e.bsky.social";
  // Year / month folders on disk: the layout the run resolves to, which cannot be split between processes.
  await makeAccount(account, { "2025-03/post_1.jpg": Buffer.alloc(16, 1) });
  try {
    await page.goto("/");
    await page.getByRole("button", { name: /^Options/ }).click();
    await page.getByRole("button", { name: "Terminal command" }).click();
    const parallel = page.getByRole("radiogroup", { name: "Parallel downloads" });
    await expect(parallel.getByRole("radio", { name: "4" })).toBeDisabled();
    await expect(page.getByText("X limits requests, so it downloads one file at a time.")).toBeVisible();

    await page.getByRole("combobox", { name: "Site" }).click();
    await page.getByRole("option", { name: "Bluesky" }).click();
    await parallel.getByRole("radio", { name: "4" }).click();
    await expect(page.getByText(/Runs as 4 processes at once/)).toBeVisible();

    await page.getByRole("combobox", { name: "Account" }).fill(account);
    await expect(page.getByText(/On disk · 1 files?/)).toBeVisible();
    for (const choice of ["2", "3", "4"]) await expect(parallel.getByRole("radio", { name: choice })).toBeDisabled();
    await expect(page.getByText("Parallel downloads aren't available for this account's folders.")).toBeVisible();
    await expect(page.getByText(/Runs as 4 processes at once/)).toHaveCount(0);
  } finally {
    await removeAccount(account);
  }
});

test.describe("video player", () => {
  // Two real, tiny clips: the lightbox's own controls need a video the browser can play.
  const account = "example_player_e2e";
  test.describe.configure({ mode: "serial" });
  accountFor(account, async () => {
    const video = await clip();
    return { "Video/1800000000000009001_1.webm": video, "Video/1800000000000009002_1.webm": video };
  });

  async function openFirst(page: Page) {
    await page.goto(`/library/${account}`);
    await page.locator("button[data-index]").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("video")).toBeVisible();
    await expect.poll(() => dialog.locator("video").evaluate((el: HTMLVideoElement) => el.duration)).toBeGreaterThan(5);
    const video = <T>(read: (el: HTMLVideoElement) => T) => dialog.locator("video").evaluate(read);
    const scale = () => video((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);
    return { dialog, video, scale };
  }

  test("zoom scales the picture only, also in fullscreen", async ({ page }) => {
    const { dialog, scale } = await openFirst(page);
    await expect(dialog.locator("video")).not.toHaveAttribute("controls", /.*/);
    const bar = dialog.getByRole("group", { name: "Video controls" });
    await expect(bar).toBeVisible();
    const barBefore = await bar.boundingBox();
    const zoomIn = async () => {
      await page.keyboard.press("+");
      await expect.poll(scale).toBeGreaterThan(1.4);
    };
    await zoomIn();
    expect(await bar.boundingBox()).toEqual(barBefore);

    // Fullscreen is the viewer's, never the video's, so the zoom keeps working inside it.
    await page.keyboard.press("0");
    const header = dialog.getByRole("toolbar", { name: "Viewer actions" });
    const filmstrip = dialog.getByRole("group", { name: "Nearby files" });
    await expect(header).toBeVisible();
    await expect(filmstrip).toBeVisible();
    await dialog.getByRole("button", { name: "Fullscreen", exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.tagName ?? null)).toBe("HTML");
    // Only the picture and its control bar stay.
    await expect(header).toHaveCount(0);
    await expect(filmstrip).toHaveCount(0);
    await expect(bar).toBeVisible();
    await zoomIn();
    await dialog.getByRole("button", { name: "Exit fullscreen" }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
    await expect(header).toBeVisible();
    await expect(filmstrip).toBeVisible();

    // The header's own button goes away with the header; the shortcuts must outlive it.
    await page.keyboard.press("0");
    await dialog.getByRole("button", { name: "Fullscreen (F)" }).click();
    await expect(header).toHaveCount(0);
    await zoomIn();
    await page.keyboard.press("f");
    await expect(header).toBeVisible();
  });

  test("the speed slider snaps through 0.1x to 3x and the viewer keeps it between files", async ({ page }) => {
    const { dialog, video } = await openFirst(page);
    const rate = () => video((el) => el.playbackRate);
    const speed = dialog.getByRole("button", { name: "Playback speed" });
    const slider = dialog.getByRole("slider", { name: "Playback speed" });
    const barHeight = async () => (await dialog.getByRole("group", { name: "Video controls" }).boundingBox())!.height;
    await speed.click();
    await expect(slider).toHaveAttribute("max", "12");
    await expect(slider).toHaveAttribute("step", "1");
    await slider.focus();
    await page.keyboard.press("Home");
    const seen: number[] = [];
    for (let step = 0; step < 13; step++) {
      seen.push(await rate());
      await page.keyboard.press("ArrowRight");
    }
    expect(seen).toEqual([0.1, 0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3]);

    // The slider sits on the button row, not on a row of its own, and a double click puts it back to 1x.
    const open = await barHeight();
    await speed.click();
    await expect(slider).toHaveCount(0);
    expect(await barHeight()).toBe(open);
    await speed.click();
    await slider.dblclick();
    expect(await rate()).toBe(1);
    await slider.focus();
    await page.keyboard.press("ArrowRight");
    await dialog.focus();
    await page.keyboard.press("ArrowRight");
    await expect(dialog).toContainText("2 of 2");
    await expect.poll(rate).toBe(1.25);
  });

  test("a double click on the outer thirds skips 5 seconds; the middle does not zoom a video", async ({ page }) => {
    const { dialog, video, scale } = await openFirst(page);
    const time = () => video((el) => el.currentTime);
    await video((el) => {
      el.pause();
      el.currentTime = 6;
    });
    const stage = (await dialog.locator("[style*='touch-action']").first().boundingBox())!;
    const doubleClickAt = (x: number) => page.mouse.dblclick(stage.x + stage.width * x, stage.y + stage.height / 2);
    await doubleClickAt(0.9);
    await expect.poll(time).toBeCloseTo(11, 0);
    await doubleClickAt(0.1);
    await expect.poll(time).toBeCloseTo(6, 0);
    expect(await video((el) => el.paused)).toBe(true);
    await doubleClickAt(0.5);
    // Nothing should happen, so give a zoom the time to show before reading the scale.
    await page.waitForTimeout(500);
    expect(await scale()).toBe(1);
  });

  test("everything that can be set for a video is in reach in fullscreen, menus and questions too", async ({ page }) => {
    const { dialog } = await openFirst(page);
    await page.keyboard.press("f");
    await expect(dialog.getByRole("toolbar", { name: "Viewer actions" })).toHaveCount(0);
    const loop = dialog.getByRole("button", { name: "Loop" });
    await loop.click();
    await expect(loop).toHaveAttribute("aria-pressed", "true");
    for (const name of ["Autoplay", "Mute", "Playback speed", "Interpolation algorithm"]) await expect(dialog.getByRole("button", { name })).toBeVisible();
    await expect(dialog.getByRole("button", { name: /^Smooth motion/ })).toBeVisible();

    // Nothing outside the fullscreen element is drawn, which no visibility check would notice.
    const drawn = (item: Locator) =>
      item.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const top = document.elementFromPoint(x + width / 2, y + height / 2);
        return document.fullscreenElement !== null && document.fullscreenElement.contains(element) && top !== null && (element.contains(top) || top.contains(element));
      });
    await dialog.getByRole("button", { name: "Interpolation algorithm" }).click();
    await expect.poll(() => drawn(page.getByRole("menuitemradio").first())).toBe(true);
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);
    await dialog.locator("video").click({ button: "right" });
    await expect.poll(() => drawn(page.getByRole("menuitem").first())).toBe(true);
    await page.keyboard.press("Escape");
    await dialog.focus();
    await page.keyboard.press("Delete");
    await expect.poll(() => drawn(page.getByRole("alertdialog"))).toBe(true);
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  });

  for (const look of ["classic", "glass", "shadcn"]) {
    test(`the player's sliders sit on the centre line of the buttons beside them in ${look}`, async ({ page }) => {
      if (look !== "classic") await page.addInitScript((name) => localStorage.setItem("gather-look", name), look);
      const { dialog } = await openFirst(page);
      const middle = async (item: Locator) => {
        const box = (await item.boundingBox())!;
        return box.y + box.height / 2;
      };
      const mute = dialog.getByRole("button", { name: "Mute" });
      await mute.hover();
      const slider = dialog.getByRole("slider", { name: "Volume" });
      // The thumb's own element: a shadcn slider's input lies over it, the kit's is a point in the middle of its canvas.
      const off = async () => Math.abs((await middle(slider)) - (await middle(mute.locator("svg"))));
      await expect.poll(off).toBeLessThanOrEqual(0.5);
      if (look === "shadcn") {
        const track = dialog.locator("[data-slot=slider-track]").last();
        expect(Math.abs((await middle(track)) - (await middle(mute.locator("svg"))))).toBeLessThanOrEqual(0.5);
      }
    });
  }

  test("autoplay is remembered, so a video opened later plays", async ({ page }) => {
    const { dialog, video } = await openFirst(page);
    const paused = () => video((el) => el.paused);
    const autoplay = dialog.getByRole("button", { name: "Autoplay" });
    await autoplay.click();
    await expect(autoplay).toHaveAttribute("aria-pressed", "true");
    await expect.poll(paused).toBe(false);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.locator("button[data-index]").nth(1).click();
    await expect(autoplay).toHaveAttribute("aria-pressed", "true");
    await expect.poll(paused).toBe(false);
  });
});

test("the account page and the favorites view load with a favorite, partly watched video", async ({ page }) => {
  const account = "example_marks_e2e";
  const name = "1800000000000009101_1.webm";
  await makeAccount(account, { [`Video/${name}`]: await clip() });
  // The Server Action whose arguments contain `argument`; opening an account sends one of its own.
  const action = (argument: string) =>
    page.waitForResponse((response) => {
      const request = response.request();
      return Boolean(request.headers()["next-action"]) && (request.postData() ?? "").includes(argument);
    });
  try {
    await visit(page, `/library/${account}`);
    const tile = page.getByRole("button", { name, exact: true });
    await tile.hover();
    const starred = action(",true]");
    await page.getByRole("button", { name: "Add to favorites", exact: true }).click();
    await (await starred).finished();

    await tile.click();
    const dialog = page.getByRole("dialog");
    const video = dialog.locator("video");
    await expect.poll(() => video.evaluate((el: HTMLVideoElement) => el.duration)).toBeGreaterThan(5);
    await video.evaluate(
      (el: HTMLVideoElement) =>
        new Promise<void>((resolve) => {
          el.pause();
          el.addEventListener("seeked", () => resolve(), { once: true });
          el.currentTime = 7;
        }),
    );
    const resumed = action(`Video/${name}`);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await (await resumed).finished();

    for (const path of [`/library/${account}`, "/library?view=favorites"]) {
      await visit(page, path);
      await expect(tile).toBeVisible();
      await expect(tile.locator("..").getByTitle("Partly watched")).toBeVisible();
      await expect(tile.locator("..").getByRole("button", { name: "Remove from favorites" })).toBeVisible();
      await expectNoCrash(page);
    }
  } finally {
    await removeAccount(account);
  }
});

test("an album is made from a selection and opens without a client error", async ({ page }) => {
  const account = "example_album_e2e";
  const name = `E2E album ${Date.now()}`;
  await makeAccount(account, { "Image/1800000000000000001_1.png": solidPng() });
  try {
    await visit(page, `/library/${account}`);
    const tile = page.locator("[data-tile-id]").first();
    await tile.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Add to album…" }).click();
    await page.getByLabel("New album").fill(name);
    await page.getByRole("button", { name: "Make album" }).click();
    await expect(page.getByText(`Added 1 post to ${name}`)).toBeVisible();

    await visit(page, "/library");
    await page.locator("[data-user-album]").filter({ hasText: name }).click();
    await expect(heading(page, name, 1)).toBeVisible();
    await expectNoCrash(page);
    await page.getByRole("button", { name: "Delete album" }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(heading(page, "Library", 1)).toBeVisible();
  } finally {
    await removeAccount(account);
  }
});

test("a missing album says so without a client error", async ({ page }) => {
  await visit(page, "/library?view=album&id=000000000000");
  await expect(page.getByText("That album doesn't exist any more.")).toBeVisible();
  await expectNoCrash(page);
});

test("the duplicate finder finds a copy without a client error", async ({ page }) => {
  const account = "example_dupes_e2e";
  await makeAccount(account, { "Image/1800000000000000001_1.png": solidPng(), "Image/1800000000000000002_1.png": solidPng() });
  try {
    await visit(page, "/library?view=duplicates");
    await page.getByRole("button", { name: /Find duplicates|Look again/ }).click();
    await expect(page.getByText("Same file").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("radio", { name: new RegExp(`Keep ${account}/`) })).toHaveCount(2);
    await expectNoCrash(page);
  } finally {
    await removeAccount(account);
  }
});

test("storage lists an account's photos without a client error", async ({ page }) => {
  const account = "example_storage_e2e";
  await makeAccount(account, { "Image/1800000000000000001_1.png": solidPng() });
  try {
    await visit(page, "/library?view=storage");
    await expect(page.getByRole("link", { name: account })).toBeVisible();
    await expect(page.getByText(/1 photo, /).first()).toBeVisible();
    await page.getByRole("link", { name: "Open Settings, Storage" }).click();
    await expect(heading(page, "Storage")).toBeVisible();
    await expectNoCrash(page);
  } finally {
    await removeAccount(account);
  }
});

test.describe("an open account page during a download", () => {
  const account = "e2e_live";
  accountFor(account, async () => ({ "Image/1990000000000000001_1.png": solidPng(), "Image/1990000000000000002_1.png": solidPng() }));

  test("shows added and removed files from a list of changes, without loading the page again", async ({ page }) => {
    await visit(page, `/library/${account}`);
    await expect(page.getByText(/^2 files, /)).toBeVisible();
    await page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true));
    const reloads: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes(`/library/${account}`) && !request.url().includes("/api/")) reloads.push(request.url());
    });

    const changes = page.waitForResponse((response) => response.url().includes("/api/library/changes"));
    await makeAccount(account, { "Image/1990000000000000003_1.png": solidPng() });
    const { files } = (await (await changes).json()) as { files: { base?: string; items: { name: string }[]; meta: { dimensions: object } } };
    expect(files.base).toBeTruthy();
    expect(files.items.map((item) => item.name)).toEqual(["1990000000000000003_1.png"]);
    expect(files.meta.dimensions).toEqual({ "Image/1990000000000000003_1.png": [160, 120] });
    await expect(page.getByText(/^3 files, /)).toBeVisible();

    await rm(mediaPath(account, "Image/1990000000000000001_1.png"));
    await expect(page.getByText(/^2 files, /)).toBeVisible({ timeout: 20_000 });
    expect(reloads).toEqual([]);
    expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true);
  });
});

test.describe("finding posts", () => {
  const account = "e2e_search";
  accountFor(account, async () => ({
    "Image/1990000000000000011_1.png": solidPng(),
    "Image/1990000000000000011_1.png.json": JSON.stringify({ category: "twitter", tweet_id: 1, content: "Quiet harbour at dawn" }),
    "Image/1990000000000000012_1.png": solidPng(),
  }));

  test("by a word of the caption, from the Library", async ({ page }) => {
    await visit(page, "/library");
    await page.getByRole("searchbox", { name: "Find an account" }).fill("harbour");
    await page.getByRole("link", { name: "Look for it in posts" }).click();
    await expect(page.getByRole("status").filter({ hasText: /^1 post$/ })).toBeVisible();
    await expect(page.getByRole("link", { name: account })).toBeVisible();
    await page.getByRole("searchbox", { name: "Find posts" }).fill("nothing like it");
    await expect(page.getByText("No post matches.")).toBeVisible();
  });
});

test("favorites and albums can be exported and imported again", async ({ page }) => {
  await visit(page, "/settings");
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export…" }).click();
  const file = await (await download).path();
  await page.getByLabel("File to import").setInputFiles(file);
  await expect(page.getByText("Everything in it was here already.")).toBeVisible();
  await page.getByLabel("File to import").setInputFiles({ name: "other.json", mimeType: "application/json", buffer: Buffer.from("{}") });
  await expect(page.getByText("That isn't a grabberX favorites and albums file.")).toBeVisible();
});

test("the request limit settings take a List's address and refuse anything else", async ({ page }) => {
  await visit(page, "/settings?tab=downloads");
  const field = page.getByRole("textbox", { name: "Check X accounts with a List" });
  await field.fill("https://x.com/someone");
  await field.blur();
  await expect(page.getByText("Paste a List's address, like x.com/i/lists/1234567890.")).toBeVisible();
  await field.fill("https://x.com/i/lists/1234567890");
  await field.blur();
  await expect(field).toHaveValue("1234567890");
  await field.fill("");
  await field.blur();
  await expect.poll(async () => (await stored("settings.json"))?.xList).toBe("");
});

test.describe("in the desktop app", () => {
  // What tells the server to render the desktop app's own rows.
  test.use({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0 Electron/38.0.0 Safari/537.36" });

  test("the desktop app can start with Windows, as Windows says it does", async ({ page }) => {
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
  });
});
