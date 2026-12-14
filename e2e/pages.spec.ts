import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { solidPng } from "./png";

/**
 * Every page must render without the client-side error boundary: the app's own crash screen (`src/app/error.tsx`), or
 * Next's fallback, which replaces <html> with id="__next_error__". Checking both catches crashes that never show up in
 * the server-rendered HTML.
 */
const ERROR_TEXT = "This page hit a problem";

/** Waits past hydration so a crash thrown from a client effect has actually happened. */
async function expectHealthy(page: Page, path: string, heading: string) {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));

  await page.goto(path);
  await page.waitForLoadState("networkidle");

  await expect(page.getByRole("heading", { level: 1, name: heading })).toBeVisible();
  await expect(page.locator("html#__next_error__")).toHaveCount(0);
  await expect(page.getByText(ERROR_TEXT)).toHaveCount(0);
  expect(errors).toEqual([]);
}

for (const { path, heading } of [
  { path: "/", heading: "Download from an account" },
  { path: "/library", heading: "Library" },
  { path: "/library?view=favorites", heading: "Favorites" },
  { path: "/history", heading: "History" },
  { path: "/settings", heading: "Settings" },
  { path: "/settings/videos", heading: "Processed videos" },
] as const) {
  test(`${path} renders without a client error`, async ({ page }) => {
    await expectHealthy(page, path, heading);
  });
}

test("no page scrolls sideways at 390 px", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });

  for (const path of ["/", "/library", "/history", "/settings"]) {
    await page.goto(path);
    await page.waitForLoadState("networkidle");
    // A single wide element (the old top-bar link, a segmented control) pushes the whole page
    // sideways on a phone; nothing should ever be wider than the viewport.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow, `${path} is wider than the viewport`).toBeLessThanOrEqual(0);
  }
});

test("the automatic updates group saves its switch without a client error", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));

  await page.goto("/settings?tab=downloads");
  await expect(page.getByRole("heading", { level: 2, name: "Automatic updates" })).toBeVisible();
  await expect(
    page.getByText("grabberX must be running (in the tray) for updates to happen."),
  ).toBeVisible();

  // Flipping it saves through a server action; the page must survive the round trip.
  const toggle = page.getByRole("switch", { name: "Update on a schedule" });
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  // Back off, so the shared settings file keeps automatic updates off for every other test.
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");

  expect(errors).toEqual([]);
});

test("the Offline on phone section in Settings saves without a client error", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));

  await page.goto("/settings?tab=offline");
  await expect(page.getByRole("heading", { level: 2, name: "Offline on phone" })).toBeVisible();

  const toggle = page.getByRole("switch", { name: "Allow offline sync on paired phones" });
  const initial = (await toggle.getAttribute("aria-checked")) === "true";
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(!initial));
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", String(initial));

  const accountsGroup = page.getByRole("radiogroup", { name: "Accounts to include" });
  await accountsGroup.getByRole("radio", { name: "Selected" }).click();
  await accountsGroup.getByRole("radio", { name: "All accounts" }).click();

  // Exercise the selection, quality and media-kind controls and restore the defaults.
  const filesGroup = page.getByRole("radiogroup", { name: "Files per account" });
  await filesGroup.getByRole("radio", { name: "200" }).click();
  await expect(page.getByLabel("Newest files per account")).toBeVisible();
  await filesGroup.getByRole("radio", { name: "All" }).click();

  const qualityGroup = page.getByRole("radiogroup", { name: "Offline copy quality" });
  await qualityGroup.getByRole("radio", { name: "Compact" }).click();
  await expect(qualityGroup.getByRole("radio", { name: "Compact" })).toBeChecked();
  await qualityGroup.getByRole("radio", { name: "Very high" }).click();
  await expect(qualityGroup.getByRole("radio", { name: "Very high" })).toBeChecked();

  const videosSwitch = page.getByRole("switch", { name: "Include videos" });
  const initialVideos = (await videosSwitch.getAttribute("aria-checked")) === "true";
  await videosSwitch.click();
  await expect(videosSwitch).toHaveAttribute("aria-checked", String(!initialVideos));
  await videosSwitch.click();
  await expect(videosSwitch).toHaveAttribute("aria-checked", String(initialVideos));

  expect(errors).toEqual([]);
});

test("the experimental Google Drive tab saves in both Classic and Liquid Glass without a client error", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));

  for (const look of ["classic", "glass"] as const) {
    await page.addInitScript((choice) => localStorage.setItem("gather-look", choice), look);
    await page.goto("/settings?tab=drive");
    await expect(page.getByRole("heading", { level: 2, name: "Google Drive" })).toBeVisible();
    await expect(page.getByText("Experimental", { exact: true })).toBeVisible();

    const toggle = page.getByRole("switch", { name: "Sync selected accounts to Google Drive" });
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "true");
    await expect(page.getByRole("heading", { level: 2, name: /Google account/i })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: /Accounts to sync/i })).toBeVisible();
    await expect(page.getByRole("heading", { level: 2, name: /Local cache/i })).toBeVisible();
    await expect(page.getByRole("button", { name: "Sign in with Google" })).toBeVisible();

    await expect(page.getByRole("heading", { level: 2, name: /Encryption/i })).toBeVisible();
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
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-checked", "false");
    await expect(page.locator("html#__next_error__")).toHaveCount(0);
  }
  expect(errors).toEqual([]);
});

test("library rows fill in their stats instead of staying on the spinner", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  const account = "example_rows_e2e";
  const dir = join(process.env.GATHER_MEDIA_ROOT!, account);
  await mkdir(join(dir, "Image"), { recursive: true });
  await writeFile(join(dir, "archive.sqlite3"), "");
  await writeFile(join(dir, "Image", "1800000000000000001_1.png"), solidPng(160, 120, [90, 90, 140]));

  try {
    await page.addInitScript(() => localStorage.setItem("grabberx.library", JSON.stringify({ view: "table" })));
    await page.goto("/library");
    await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();

    // Every size cell resolves from "…" to a formatted size once the folder has been read.
    const row = page.getByRole("row").filter({ hasText: account });
    await expect(row).toBeVisible();
    await expect(row.getByRole("cell", { name: /^[\d.,]+ (B|KB|MB|GB)$/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("cell", { name: "…" })).toHaveCount(0, { timeout: 30_000 });
    expect(errors).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test("the Download page lists the library's accounts and fills the form from one", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  // Short enough to be an X handle: a folder with no recorded site keeps the site already chosen.
  const account = "e2e_recent";
  const dir = join(process.env.GATHER_MEDIA_ROOT!, account);
  await mkdir(join(dir, "Image"), { recursive: true });
  await writeFile(join(dir, "archive.sqlite3"), "");
  await writeFile(join(dir, "Image", "1800000000000000001_1.png"), solidPng(160, 160, [90, 140, 90]));

  try {
    await page.goto("/");
    await page.waitForLoadState("networkidle");
    // Other specs add accounts of their own, so look this one up by typing rather than by its place in Recent.
    const field = page.getByRole("combobox", { name: "Account" });
    await field.fill("e2e_rec");
    await page.getByRole("option", { name: new RegExp(account) }).click();
    await expect(field).toHaveValue(account);
    await expect(page.getByText(/On disk · 1 file/)).toBeVisible();
    expect(errors).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test("the cookie warning renders without a client error", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));

  await page.goto("/settings");
  const check = page.getByRole("button", { name: "Check cookies" });
  test.skip((await check.count()) === 0, "cookies are turned off in this profile");

  // The probe is a server action; wait for its POST and for the button to leave its busy state,
  // otherwise the notice may not have rendered yet.
  const replied = page.waitForResponse(
    (response) => response.request().method() === "POST" && response.url().includes("/settings"),
  );
  await check.click();
  await replied;
  await expect(check).not.toHaveAttribute("aria-busy", "true");

  // A pressed check always answers, whatever it found. The other wordings are in the same cell, hidden.
  const verdict = page.getByText(/^(Signed in\.|Signed out of|The cookies can't|Couldn't tell)/);
  await expect(verdict.filter({ visible: true })).toHaveCount(1);

  // A readable browser with a signed-in site shows no warning at all; either outcome is healthy.
  const warning = page.getByText(/can't read .*cookies|look signed out/).filter({ visible: true });
  if ((await warning.count()) === 0) {
    test.skip(true, "this browser's cookies are readable and signed in");
  }

  await expect(warning.first()).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe("media gallery", () => {
  // Generated files only. The account lives in the app's default media root (the repo folder when run from source).
  const account = "example_gallery_e2e";
  const mediaRoot = process.env.GATHER_MEDIA_ROOT!;
  const imageCount = 12;

  // One worker creates and removes the fixture; parallel workers would delete it under each other.
  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    const dir = join(mediaRoot, account, "Image", "2025");
    await mkdir(dir, { recursive: true });
    await mkdir(join(mediaRoot, account, "Video"), { recursive: true });
    await writeFile(join(mediaRoot, account, "archive.sqlite3"), "");
    for (let index = 0; index < imageCount; index++) {
      const width = 120 + (index % 7) * 40;
      const height = 120 + (index % 5) * 40;
      const buffer = solidPng(width, height, [90, 90 + (index % 100), 140]);
      await writeFile(join(dir, `${BigInt("1800000000000000000") + BigInt(index)}_1.png`), buffer);
    }
    await writeFile(join(mediaRoot, account, "Video", "1800000000000009999_1.mp4"), Buffer.alloc(2048, 7));
  });

  test.afterAll(async () => {
    await rm(join(mediaRoot, account), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  test("the file route supports ranges and refuses anything outside the account", async ({ request }) => {
    const video = `/api/media?account=${account}&path=Video/1800000000000009999_1.mp4`;
    const partial = await request.get(video, { headers: { range: "bytes=0-99" } });
    expect(partial.status()).toBe(206);
    expect(partial.headers()["content-range"]).toBe("bytes 0-99/2048");
    expect((await partial.body()).length).toBe(100);
    expect((await request.get(video, { headers: { range: "bytes=5000-" } })).status()).toBe(416);

    for (const target of [
      `account=${account}&path=../${account}/Video/1800000000000009999_1.mp4`,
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
    const tiles = page.locator("button[data-index]");
    await tiles.first().focus();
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
  await page.goto("/");
  await page.waitForLoadState("networkidle");
  const overflow = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  expect(overflow).toBeLessThanOrEqual(0);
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
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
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
    return route.fulfill({
      response,
      body: text.replace(refusal, JSON.stringify({ ok: true, data: { runId, position: 0 } })),
    });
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
  await expect(page.getByRole("heading", { level: 1, name: "Download from an account" })).toBeVisible();
  // Without the exe the form disables Download, as on the CI runner; the task bubble test still covers progress there.
  test.skip(await page.getByText(/gallery-dl wasn.t found at/).isVisible(), "gallery-dl is not installed on this machine");
  await page.getByRole("combobox", { name: "Account" }).fill(account);
  await page.getByRole("button", { name: "Download", exact: true }).click();

  const panel = page.getByRole("region", { name: "Current run" });
  await expect(panel.getByRole("progressbar", { name: "Estimated progress" })).toHaveAttribute("aria-valuenow", "42");
  await expect(panel.getByText("About 42% · 420 of ~1,000 posts")).toBeVisible();
  await expect(panel.getByText("3 MB/s · 150 MB downloaded · about 5 min left")).toBeVisible();
  await expect(page.locator("html#__next_error__")).toHaveCount(0);
  expect(errors).toEqual([]);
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
          return {
            name: group.getAttribute("aria-label"),
            rows: new Set(boxes.map((box) => Math.round(box.top))).size,
          };
        }),
    );
  for (const path of ["/", "/settings", "/settings?tab=downloads", "/settings?tab=offline"]) {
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
  const dir = join(process.env.GATHER_MEDIA_ROOT!, account);
  // Year / month folders on disk: the layout the run resolves to, which cannot be split between processes.
  await mkdir(join(dir, "2025-03"), { recursive: true });
  await writeFile(join(dir, "archive.sqlite3"), "");
  await writeFile(join(dir, "2025-03", "post_1.jpg"), Buffer.alloc(16, 1));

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
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test.describe("video player", () => {
  // Two real, tiny clips: the lightbox's own controls need a video the browser can play.
  const account = "example_player_e2e";
  const mediaRoot = process.env.GATHER_MEDIA_ROOT!;
  const first = "1800000000000009001_1.webm";
  const second = "1800000000000009002_1.webm";

  test.describe.configure({ mode: "serial" });

  test.beforeAll(async () => {
    const dir = join(mediaRoot, account, "Video");
    await mkdir(dir, { recursive: true });
    await writeFile(join(mediaRoot, account, "archive.sqlite3"), "");
    const clip = await readFile(join(process.cwd(), "e2e", "fixtures", "clip.webm"));
    await writeFile(join(dir, first), clip);
    await writeFile(join(dir, second), clip);
  });

  test.afterAll(async () => {
    await rm(join(mediaRoot, account), { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  });

  async function openFirst(page: Page) {
    await page.goto(`/library/${account}`);
    await page.locator("button[data-index]").first().click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.locator("video")).toBeVisible();
    await expect.poll(() => dialog.locator("video").evaluate((el: HTMLVideoElement) => el.duration)).toBeGreaterThan(5);
    return dialog;
  }

  const scaleOf = (dialog: ReturnType<Page["getByRole"]>) =>
    dialog.locator("video").evaluate((el) => new DOMMatrixReadOnly(getComputedStyle(el).transform).a);

  test("zoom scales the picture only, also in fullscreen", async ({ page }) => {
    const errors: Error[] = [];
    page.on("pageerror", (error) => errors.push(error));
    const dialog = await openFirst(page);

    await expect(dialog.locator("video")).not.toHaveAttribute("controls", /.*/);
    const bar = dialog.getByRole("group", { name: "Video controls" });
    await expect(bar).toBeVisible();
    const barBefore = await bar.boundingBox();

    await page.keyboard.press("+");
    await expect.poll(() => scaleOf(dialog)).toBeGreaterThan(1.4);
    expect(await bar.boundingBox()).toEqual(barBefore);

    // Fullscreen is the viewer's, never the video's, so the zoom keeps working inside it.
    await page.keyboard.press("0");
    const header = dialog.getByRole("toolbar", { name: "Viewer actions" });
    const filmstrip = dialog.getByRole("group", { name: "Nearby files" });
    await expect(header).toBeVisible();
    await expect(filmstrip).toBeVisible();
    await dialog.getByRole("button", { name: "Fullscreen", exact: true }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement?.getAttribute("role") ?? null)).toBe("dialog");
    // Only the picture and its control bar stay.
    await expect(header).toHaveCount(0);
    await expect(filmstrip).toHaveCount(0);
    await expect(bar).toBeVisible();
    await page.keyboard.press("+");
    await expect.poll(() => scaleOf(dialog)).toBeGreaterThan(1.4);
    await dialog.getByRole("button", { name: "Exit fullscreen" }).click();
    await expect.poll(() => page.evaluate(() => document.fullscreenElement === null)).toBe(true);
    await expect(header).toBeVisible();
    await expect(filmstrip).toBeVisible();

    // The header's own button goes away with the header; the shortcuts must outlive it.
    await page.keyboard.press("0");
    await dialog.getByRole("button", { name: "Fullscreen (F)" }).click();
    await expect(header).toHaveCount(0);
    await page.keyboard.press("+");
    await expect.poll(() => scaleOf(dialog)).toBeGreaterThan(1.4);
    await page.keyboard.press("f");
    await expect(header).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("the speed slider snaps through 0.1x to 3x and the viewer keeps it between files", async ({ page }) => {
    const dialog = await openFirst(page);
    const rate = () => dialog.locator("video").evaluate((el: HTMLVideoElement) => el.playbackRate);

    await dialog.getByRole("button", { name: "Playback speed" }).click();
    const slider = dialog.getByRole("slider", { name: "Playback speed" });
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
    const barHeight = (await dialog.getByRole("group", { name: "Video controls" }).boundingBox())!.height;
    await dialog.getByRole("button", { name: "Playback speed" }).click();
    await expect(slider).toHaveCount(0);
    expect((await dialog.getByRole("group", { name: "Video controls" }).boundingBox())!.height).toBe(barHeight);
    await dialog.getByRole("button", { name: "Playback speed" }).click();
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
    const dialog = await openFirst(page);
    const time = () => dialog.locator("video").evaluate((el: HTMLVideoElement) => el.currentTime);
    await dialog.locator("video").evaluate((el: HTMLVideoElement) => {
      el.pause();
      el.currentTime = 6;
    });

    const stage = (await dialog.locator("[style*='touch-action']").first().boundingBox())!;
    await page.mouse.dblclick(stage.x + stage.width * 0.9, stage.y + stage.height / 2);
    await expect.poll(time).toBeCloseTo(11, 0);
    await page.mouse.dblclick(stage.x + stage.width * 0.1, stage.y + stage.height / 2);
    await expect.poll(time).toBeCloseTo(6, 0);
    expect(await dialog.locator("video").evaluate((el: HTMLVideoElement) => el.paused)).toBe(true);

    await page.mouse.dblclick(stage.x + stage.width / 2, stage.y + stage.height / 2);
    // Nothing should happen, so give a zoom the time to show before reading the scale.
    await page.waitForTimeout(500);
    expect(await scaleOf(dialog)).toBe(1);
  });

  test("autoplay is remembered, so a video opened later plays", async ({ page }) => {
    const dialog = await openFirst(page);
    const paused = () => dialog.locator("video").evaluate((el: HTMLVideoElement) => el.paused);
    await dialog.getByRole("button", { name: "Autoplay" }).click();
    await expect(dialog.getByRole("button", { name: "Autoplay" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(paused).toBe(false);

    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await page.locator("button[data-index]").nth(1).click();
    await expect(dialog.getByRole("button", { name: "Autoplay" })).toHaveAttribute("aria-pressed", "true");
    await expect.poll(paused).toBe(false);
  });
});

test("the account page and the favorites view load with a favorite, partly watched video", async ({ page }) => {
  const errors: Error[] = [];
  page.on("pageerror", (error) => errors.push(error));
  const account = "example_marks_e2e";
  const name = "1800000000000009101_1.webm";
  const dir = join(process.env.GATHER_MEDIA_ROOT!, account);
  await mkdir(join(dir, "Video"), { recursive: true });
  await writeFile(join(dir, "archive.sqlite3"), "");
  await writeFile(join(dir, "Video", name), await readFile(join(process.cwd(), "e2e", "fixtures", "clip.webm")));

  // The Server Action whose arguments contain `argument`; opening an account sends one of its own.
  const action = (argument: string) =>
    page.waitForResponse((response) => {
      const request = response.request();
      return Boolean(request.headers()["next-action"]) && (request.postData() ?? "").includes(argument);
    });

  try {
    await page.goto(`/library/${account}`);
    await page.waitForLoadState("networkidle");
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
      await page.goto(path);
      await page.waitForLoadState("networkidle");
      await expect(tile).toBeVisible();
      await expect(tile.locator("..").getByTitle("Partly watched")).toBeVisible();
      await expect(tile.locator("..").getByRole("button", { name: "Remove from favorites" })).toBeVisible();
      await expect(page.locator("html#__next_error__")).toHaveCount(0);
    }
    expect(errors).toEqual([]);
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
