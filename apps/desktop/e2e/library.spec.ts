import { rm } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { clip, expect, expectNoCrash, heading, makeAccount, mediaPath, removeAccount, solidPng, test, visit, withAccount } from "./helpers";

const one = { "Image/1800000000000000001_1.png": solidPng() };

test("covers step from 4 to 6 across with Ctrl+wheel, the list fills in its sizes, and a right click opens the app's menu", async ({ page }) => {
  const accounts = ["e2e_covers_a", "e2e_covers_b", "e2e_covers_c"];
  for (const account of accounts) await makeAccount(account, one);
  const choose = (view: object) => page.addInitScript((value) => localStorage.setItem("grabberx.library", value), JSON.stringify(view));
  try {
    await choose({ view: "covers", columns: "4" });
    await page.goto("/library");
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

    await heading(page, "Library", 1).click({ button: "right" });
    const menu = page.getByRole("menu", { name: "Page" });
    await expect(menu.getByRole("menuitem", { name: "Refresh" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menu).toHaveCount(0);

    // Every size cell goes from "…" to a size once its folder has been read.
    await choose({ view: "table" });
    await page.goto("/library");
    const row = page.getByRole("row").filter({ hasText: accounts[0] });
    await expect(row.getByRole("cell", { name: /^[\d.,]+ (B|KB|MB|GB)$/ })).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("cell", { name: "…" })).toHaveCount(0, { timeout: 30_000 });
    await expectNoCrash(page);
  } finally {
    for (const account of accounts) await removeAccount(account);
  }
});

test("the file route supports ranges and refuses anything outside the account", async ({ request }) => {
  const account = "example_route_e2e";
  const video = "Video/1800000000000009999_1.mp4";
  await withAccount(account, { [video]: Buffer.alloc(2048, 7) }, async () => {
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
});

test("a favorite and a resume point are shown on both pages, and can be exported and imported again", async ({ page }) => {
  const account = "example_marks_e2e";
  const name = "1800000000000009101_1.webm";
  // The Server Action whose arguments contain `argument`; opening an account sends one of its own.
  const action = (argument: string) =>
    page.waitForResponse((response) => {
      const request = response.request();
      return Boolean(request.headers()["next-action"]) && (request.postData() ?? "").includes(argument);
    });
  await withAccount(account, { [`Video/${name}`]: await clip() }, async () => {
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

    for (const path of [`/library/${account}`, "/favorites"]) {
      await visit(page, path);
      await expect(tile.locator("..").getByTitle("Partly watched")).toBeVisible();
      await expect(tile.locator("..").getByRole("button", { name: "Remove from favorites" })).toBeVisible();
      await expectNoCrash(page);
    }

    await visit(page, "/settings");
    const download = page.waitForEvent("download");
    await page.getByRole("button", { name: "Export…" }).click();
    const file = await (await download).path();
    await page.getByLabel("File to import").setInputFiles(file);
    // Another spec may have deleted its album since the export, which then comes back.
    await expect(page.getByText(/^(Everything in it was here already|Added \d+ albums?, \d+ album posts?)\.$/)).toBeVisible();
    await page.getByLabel("File to import").setInputFiles({ name: "other.json", mimeType: "application/json", buffer: Buffer.from("{}") });
    await expect(page.getByText("That isn't a grabberX favorites and albums file.")).toBeVisible();
  });
});

test("an album is made from a selection, opens, and is deleted", async ({ page }) => {
  const name = `E2E album ${Date.now()}`;
  await withAccount("example_album_e2e", one, async () => {
    await visit(page, "/library/example_album_e2e");
    await page.locator("[data-tile-id]").first().click({ button: "right" });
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
  });
});

test("the duplicate finder finds a copy, Storage counts it, and Find posts reads captions", async ({ page }) => {
  const account = "example_dupes_e2e";
  const files = {
    "Image/1990000000000000011_1.png": solidPng(),
    "Image/1990000000000000011_1.png.json": JSON.stringify({ category: "twitter", tweet_id: 1, content: "Quiet harbour at dawn" }),
    "Image/1990000000000000012_1.png": solidPng(),
  };
  const link = (page: Page) => page.getByRole("link", { name: account });
  await withAccount(account, files, async () => {
    await visit(page, "/library?view=duplicates");
    await page.getByRole("button", { name: /Find duplicates|Look again/ }).click();
    await expect(page.getByText("Same file").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByRole("radio", { name: new RegExp(`Keep ${account}/`) })).toHaveCount(2);

    await visit(page, "/library?view=storage");
    await expect(link(page)).toBeVisible();
    await expect(page.getByText(/2 photos, /).first()).toBeVisible();
    await page.getByRole("link", { name: "Open Settings → Storage" }).click();
    await expect(heading(page, "Storage")).toBeVisible();

    await visit(page, "/library");
    await page.getByRole("searchbox", { name: "Search accounts and posts" }).fill("harbour");
    await page.getByRole("searchbox", { name: "Search accounts and posts" }).press("Enter");
    await expect(page.getByRole("status").filter({ hasText: /^1 post$/ })).toBeVisible();
    await expect(link(page)).toBeVisible();
    await page.getByRole("searchbox", { name: "Find posts" }).fill("nothing like it");
    await expect(page.getByText("No post matches.")).toBeVisible();
    await expectNoCrash(page);
  });
});

test("an open account page shows added and removed files from a list of changes, without loading again", async ({ page }) => {
  const account = "e2e_live";
  await withAccount(account, { "Image/1990000000000000001_1.png": solidPng(), "Image/1990000000000000002_1.png": solidPng() }, async () => {
    await visit(page, `/library/${account}`);
    await expect(page.getByText(/^2 files, /)).toBeVisible();
    await page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true));
    const reloads: string[] = [];
    page.on("request", (request) => {
      // The Updates menu asks for its list with a POST to the page's address. A page is loaded with a GET.
      if (request.method() === "GET" && request.url().includes(`/library/${account}`) && !request.url().includes("/api/")) reloads.push(request.url());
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
