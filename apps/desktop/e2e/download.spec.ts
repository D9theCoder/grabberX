import { expect, expectNoCrash, heading, makeAccount, removeAccount, solidPng, test, visit, withAccount } from "./helpers";

test("the Download form fills from an account on disk, and offers parallel downloads only where they can work", async ({ page }) => {
  const account = "example-parallel-e2e.bsky.social";
  // Year / month folders on disk: the layout the run resolves to, which cannot be split between processes.
  await makeAccount(account, { "2025-03/post_1.jpg": Buffer.alloc(16, 1) });
  // Short enough to be an X handle: a folder with no recorded site keeps the site already chosen.
  await makeAccount("e2e_recent", { "Image/1800000000000000001_1.png": solidPng() });
  try {
    await visit(page, "/");
    // Other specs add accounts of their own, so look this one up by typing rather than by its place in Recent.
    const field = page.getByRole("combobox", { name: "Account" });
    await field.fill("e2e_rec");
    await page.getByRole("option", { name: /e2e_recent/ }).click();
    await expect(field).toHaveValue("e2e_recent");
    await expect(page.getByText(/On disk · 1 file/)).toBeVisible();

    await page.getByRole("button", { name: /^Options/ }).click();
    await page.getByRole("button", { name: "Terminal command" }).click();
    const parallel = page.getByRole("slider", { name: "Parallel downloads" });
    await expect(parallel).toBeDisabled();
    await expect(page.getByText("X limits requests, so it downloads one file at a time.")).toBeVisible();

    await field.fill("");
    await page.getByRole("combobox", { name: "Site" }).click();
    await page.getByRole("option", { name: "Bluesky" }).click();
    await parallel.press("End");
    await expect(page.getByText(/Runs as 128 processes at once/)).toBeVisible();
    // The fourth stop: 1, 2, 3, 4.
    await parallel.fill("3");
    await expect(page.getByText(/Runs as 4 processes at once/)).toBeVisible();

    await field.fill(account);
    await expect(page.getByText(/On disk · 1 files?/)).toBeVisible();
    await expect(parallel).toBeDisabled();
    await expect(page.getByText("Parallel downloads aren't available for this account's folders.")).toBeVisible();
    await expect(page.getByText(/Runs as 4 processes at once/)).toHaveCount(0);
  } finally {
    await removeAccount(account);
    await removeAccount("e2e_recent");
  }
});

test("the Download form offers stories where the site has them, and an account shows them by themselves", async ({ page }) => {
  await visit(page, "/");
  const field = page.getByRole("combobox", { name: "Account" });
  const stories = page.getByRole("switch", { name: "Stories" });
  await expect(stories).toHaveCount(0);

  await page.getByRole("combobox", { name: "Site" }).click();
  await page.getByRole("option", { name: "TikTok" }).click();
  await field.fill("e2e_storied");
  await expect(page.getByText(/will create e2e_storied\//)).toBeVisible();
  const posts = page.getByRole("switch", { name: "Posts" });
  await expect(posts).toBeChecked();
  await expect(posts).toBeDisabled();
  await stories.click();
  await expect(stories).toBeChecked();
  await expect(posts).toBeEnabled();
  await expect(page.getByRole("switch", { name: "Highlights" })).toHaveCount(0);

  const post = "7300000000000000001_01 a [x].png";
  const story = "7300000000000000002_01 b [y].png";
  await withAccount("e2e_storied", { [`Image/${post}`]: solidPng(), [`Stories/${story}`]: solidPng(90, 160) }, async () => {
    await visit(page, "/library/e2e_storied");
    await expect(page.locator("[data-tile-id]")).toHaveCount(2);
    const show = page.getByRole("radiogroup", { name: "Posts and stories" });
    await show.getByRole("radio", { name: "Stories" }).click();
    await expect(page.locator("[data-tile-id]")).toHaveCount(1);
    await show.getByRole("radio", { name: "All" }).click();
    await expect(page.locator("[data-tile-id]")).toHaveCount(2);
    await expectNoCrash(page);
  });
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
