import { mkdir, rm } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { chooseGlass, chooseShadcn, expect, makeAccount, mediaPath, removeAccount, solidPng, test, visit } from "./helpers";

async function makeMixedArchive(folder: string, entries: string[]) {
  const path = mediaPath(folder, "archive.sqlite3");
  await rm(path, { force: true });
  await mkdir(mediaPath(folder), { recursive: true });
  const db = new DatabaseSync(path);
  try {
    db.exec("CREATE TABLE archive (entry TEXT PRIMARY KEY) WITHOUT ROWID");
    const insert = db.prepare("INSERT OR IGNORE INTO archive (entry) VALUES (?)");
    for (const entry of entries) insert.run(entry);
  } finally {
    db.close();
  }
}

test.describe("mixed-site folder warning and split", () => {
  test.describe.configure({ mode: "serial" });

  const folder = "mixed_demo";
  const splitTarget = "mixed_demo_instagram";

  test.beforeEach(async () => {
    await removeAccount(folder);
    await removeAccount(splitTarget);
    const png = solidPng(80, 80);
    await makeAccount(folder, {
      "Image/1800000000000000001_1.jpg": png,
      "Image/3400000000000000001.jpg": png,
    });
    await makeMixedArchive(folder, [
      "twitter1800000000000000001_1",
      "instagram3400000000000000001",
    ]);
  });

  test.afterEach(async () => {
    await removeAccount(folder);
    await removeAccount(splitTarget);
  });

  test("shows warning on Library and Account page, dismisses cleanly, and splits into separate folders", async ({ page }) => {
    await visit(page, "/library");
    await expect(page.getByText(`${folder} mixes X and Instagram`)).toBeVisible();
    await expect(page.getByRole("button", { name: `Split ${folder}…` })).toBeVisible();

    // Closing the banner hides it cleanly.
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.getByText(`${folder} mixes X and Instagram`)).toBeHidden();

    // Open the mixed account page and verify the warning there too.
    await visit(page, `/library/${folder}`);
    await expect(page.getByText("This folder mixes X and Instagram")).toBeVisible();

    // Open the Split dialog, check the preview, and run the split.
    await page.getByRole("button", { name: "Split folder…" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByText(/Stays in/)).toBeVisible();
    const input = dialog.getByLabel("Folder for Instagram");
    await expect(input).toHaveValue(splitTarget);

    await dialog.getByRole("button", { name: "Split folder" }).click();
    await expect(dialog).toBeHidden({ timeout: 15_000 });
    await expect(page.getByText(new RegExp(`Split ${folder}:`))).toBeVisible();
    await expect(page.getByText("This folder mixes X and Instagram")).toBeHidden();

    // Back in Library, both folders exist and the warning is gone.
    await visit(page, "/library");
    await expect(page.getByText(`${folder} mixes X and Instagram`)).toBeHidden();
    await expect(page.getByRole("link", { name: new RegExp(`^${splitTarget}\\b`) }).first()).toBeVisible();
  });

  test("renders the mixed-site warning and split dialog in Liquid Glass and shadcn without errors", async ({ page }) => {
    await chooseGlass(page);
    await visit(page, `/library/${folder}`);
    await expect(page.locator("html")).toHaveAttribute("data-look", "glass");
    await expect(page.getByText("This folder mixes X and Instagram")).toBeVisible();
    await page.getByRole("button", { name: "Split folder…" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.getByRole("button", { name: "Cancel" }).click();

    await chooseShadcn(page);
    await visit(page, `/library/${folder}`);
    await expect(page.locator("html")).toHaveAttribute("data-look", "shadcn");
    await expect(page.getByText("This folder mixes X and Instagram")).toBeVisible();
    await page.getByRole("button", { name: "Split folder…" }).click();
    await expect(page.getByRole("dialog")).toBeVisible();
  });
});
