import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { Page } from "@playwright/test";
import { clip, expect, makeAccount, mediaPath, removeAccount, solidPng, test, visit } from "./helpers";

const LINKS = [
  ["example.com_first-clip", "https://example.com/videos/first-clip", "Video/first-clip.webm"],
  ["example.org_second-clip", "https://example.org/second-clip", "Video/second-clip.webm"],
] as const;

/** An account made by a finished download of one link. */
async function linkFolder(folder: string, account: string, file: string) {
  await makeAccount(folder, { [file]: await clip() });
  const db = new DatabaseSync(mediaPath(folder, "archive.sqlite3"), { timeout: 10_000 });
  db.exec("CREATE TABLE IF NOT EXISTS archive (entry TEXT PRIMARY KEY) WITHOUT ROWID");
  db.prepare("INSERT OR IGNORE INTO archive (entry) VALUES (?)").run(`page${folder}`);
  db.close();
  const runs = join(process.env.GATHER_HOME!, "runs");
  await mkdir(runs, { recursive: true });
  const at = "2026-01-02T10:00:00.000Z";
  const id = `2026-01-02T10-00-00_${folder}`;
  const advanced = { cookies: "none", archive: true, videoThumbnails: false, writeMetadata: false };
  await writeFile(
    join(runs, `${id}.json`),
    JSON.stringify({ id, spec: { site: "url", account, media: "all", layout: { kind: "byType" }, advanced, simulate: false }, steps: [], stepIndex: 0, status: "done", startedAt: at, endedAt: at, exitCode: 0, counts: { saved: 1, skipped: 0, failed: 0 } }),
  );
}

test.beforeAll(async () => {
  for (const [folder, link, file] of LINKS) await linkFolder(folder, link, file);
  await makeAccount("example_two", { "Image/1800000000000000001_1.png": solidPng(), "Image/1800000000000000002_1.png": solidPng() });
});
test.afterAll(async () => {
  for (const folder of ["Singles", "example_two", ...LINKS.map(([name]) => name)]) await removeAccount(folder);
});

const tidyUp = async (page: Page) => {
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("menuitem", { name: "Tidy up single files…" }).click();
};

test("Tidy up shows the list first, then puts the single files in Singles", async ({ page }) => {
  await visit(page, "/library");
  await tidyUp(page);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByText("first clip")).toBeVisible();
  await expect(dialog.getByText("example_two")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.locator('[data-album-id="example.com_first-clip"]')).toBeVisible();

  await tidyUp(page);
  await dialog.getByRole("button", { name: "Move 2 files" }).click();
  await expect(page.getByText("2 files are in Singles now.")).toBeVisible();
  await expect(page.locator('[data-album-id="Singles"]')).toBeVisible();
  await expect(page.locator('[data-album-id="example.com_first-clip"]')).toHaveCount(0);

  await visit(page, "/library/Singles");
  for (const [site, file] of [["example.com", "first-clip.webm"], ["example.org", "second-clip.webm"]] as const) {
    const section = page.getByRole("region", { name: site });
    await expect(section.getByRole("heading", { name: site })).toBeVisible();
    await expect(section.getByText("1 file", { exact: true })).toBeVisible();
    await expect(section.getByRole("button", { name: `${file}, from ${site}` })).toBeVisible();
  }
  // Nothing is drawn over the tiles.
  await expect(page.getByText("first clip", { exact: true })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Update", exact: true })).toHaveCount(0);
});
