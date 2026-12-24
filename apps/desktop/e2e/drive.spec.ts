import type { Locator, Page } from "@playwright/test";
import { rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { join } from "node:path";
import { LOOKS, chooseLook, expect, expectNoCrash, heading, makeAccount, removeAccount, solidPng, test } from "./helpers";
import type { Look } from "./helpers";

// Both turn the one Drive switch on and off.
test.describe.configure({ mode: "serial" });

const driveSwitch = (page: Page) => page.getByRole("switch", { name: "Sync selected accounts to Google Drive" });

/** Opens Drive settings in `look` and waits for its document attribute. */
const gotoLook = async (page: Page, look: Look) => {
  await chooseLook(page, look);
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
  const toggle = driveSwitch(page);
  if (!(await toggle.isVisible().catch(() => false))) return;
  const on =
    (await toggle.getAttribute("aria-checked").catch(() => null)) === "true" ||
    (await heading(page, /Google account/i).isVisible().catch(() => false));
  if (!on) return;
  await turnOff(page, toggle).catch(() => {});
});

test("a key is made, a wrong one is refused, and accounts to sync are only marked until Save, in a list that never scrolls sideways in any look", async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const accounts = ["example_drive_a", "example_drive_b", "example_drive_c", "example_drive_d"];
  const colours: [number, number, number][] = [[200, 90, 90], [90, 160, 90], [90, 110, 200], [190, 160, 70]];
  for (const [index, account] of accounts.entries()) {
    await makeAccount(account, { "Image/1800000000000000001_1.png": solidPng(160, 120, colours[index]) });
  }
  try {
    for (const look of LOOKS) {
      await gotoLook(page, look);
      await expect(page.getByText("Experimental", { exact: true })).toBeVisible();
      const toggle = driveSwitch(page);
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await turnOn(page, toggle);
      for (const name of [/Accounts to sync/i, /Local cache/i, /Encryption/i]) await expect(heading(page, name)).toBeVisible();
      await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
      await expect(page.getByRole("switch", { name: "Encrypt uploads" })).toHaveAttribute("aria-checked", "true");
      if (look === "classic") {
        // A retry finds the key that was made before.
        const create = page.getByRole("button", { name: "Create key" });
        if (await create.isVisible()) await create.click();
        else await page.getByRole("button", { name: "Show", exact: true }).click();
        await expect(page.locator("[data-recovery-key]")).toHaveText(/^([0-9A-Z]{4}-){13}[0-9A-Z]{4}$/);
        await page.getByRole("button", { name: "Enter a key" }).click();
        await page.getByRole("textbox", { name: "Key to add" }).fill("not a key");
        await page.getByRole("button", { name: "Add key" }).click();
        await expect(page.getByText("That recovery key isn't right. Check it and try again.")).toBeVisible();
      }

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
      // One scrollbar, the list's, and Save in sight however low the window is.
      const size = page.viewportSize()!;
      await page.setViewportSize({ width: size.width, height: 420 });
      const scrollers = await list.evaluate((el) => {
        const found: string[] = [];
        for (let at: Element | null = el; at && at !== document.body; at = at.parentElement) {
          if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) found.push(at.hasAttribute("data-check-list") ? "list" : at.className);
        }
        return found;
      });
      expect(scrollers, `what scrolls in ${look}`).toEqual(["list"]);
      await expect(dialog.getByRole("button", { name: "Save" })).toBeInViewport({ ratio: 1 });
      await page.setViewportSize(size);
      if (process.env.PW_SHOTS) await page.screenshot({ path: `${process.env.PW_SHOTS}/picker-${look}.png` });
      if (look === "classic") {
        await dialog.getByRole("button", { name: "Clear" }).click();
        await box(accounts[0]!).click();
        await expect(box(accounts[0]!)).toBeChecked();
        await expect(dialog.getByText(/^1 of \d+ chosen$/)).toBeVisible();
        await dialog.getByRole("button", { name: "Cancel" }).click();
        await expect(dialog).toBeHidden();
        await expect(page.getByText(/^0 of \d+ chosen$/)).toBeVisible();

        // The ticks that were cancelled are gone; the ones that are saved come back.
        await openPicker();
        await expect(box(accounts[0]!)).not.toBeChecked();
      }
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
    for (const look of LOOKS) {
      await gotoLook(page, look);
      const toggle = driveSwitch(page);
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
    const toggle = driveSwitch(page);
    await turnOff(page, toggle);
  } finally {
    await rm(signIn, { force: true });
    drive.closeAllConnections();
    drive.close();
    await removeAccount(account);
  }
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
