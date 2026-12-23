import { DatabaseSync } from "node:sqlite";
import { chooseLook, expect, expectNoCrash, makeAccount, mediaPath, removeAccount, solidPng, test, visit } from "./helpers";

const folder = "mixed_demo";
const splitTarget = "mixed_demo_instagram";

/** One folder with an X post and an Instagram post, as its download record says. */
async function makeMixedAccount() {
  await makeAccount(folder, { "Image/1800000000000000001_1.jpg": solidPng(80, 80), "Image/3400000000000000001.jpg": solidPng(80, 80) });
  const db = new DatabaseSync(mediaPath(folder, "archive.sqlite3"));
  db.exec("CREATE TABLE archive (entry TEXT PRIMARY KEY) WITHOUT ROWID");
  for (const entry of ["twitter1800000000000000001_1", "instagram3400000000000000001"]) db.prepare("INSERT INTO archive (entry) VALUES (?)").run(entry);
  db.close();
}

test.afterEach(async () => {
  for (const account of [folder, splitTarget]) await removeAccount(account);
});

test("a folder that mixes two sites says so in every look, and splits into separate folders", async ({ page }) => {
  await makeMixedAccount();
  const dialog = page.getByRole("dialog");
  const warning = page.getByText("This folder mixes X and Instagram");
  for (const look of ["glass", "shadcn", "classic"] as const) {
    await chooseLook(page, look);
    await visit(page, `/library/${folder}`);
    await expect(warning).toBeVisible();
    await page.getByRole("button", { name: "Split folder…" }).click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toBeHidden();
    await expectNoCrash(page);
  }

  // In the Library the banner can be closed.
  await visit(page, "/library");
  const banner = page.getByText(`${folder} mixes X and Instagram`);
  await expect(banner).toBeVisible();
  await expect(page.getByRole("button", { name: `Split ${folder}…` })).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(banner).toBeHidden();

  await visit(page, `/library/${folder}`);
  await page.getByRole("button", { name: "Split folder…" }).click();
  await expect(dialog.getByText(/Stays in/)).toBeVisible();
  await expect(dialog.getByLabel("Folder for Instagram")).toHaveValue(splitTarget);
  await dialog.getByRole("button", { name: "Split folder" }).click();
  await expect(dialog).toBeHidden({ timeout: 15_000 });
  await expect(page.getByText(new RegExp(`Split ${folder}:`))).toBeVisible();
  await expect(warning).toBeHidden();

  await visit(page, "/library");
  await expect(banner).toBeHidden();
  await expect(page.getByRole("link", { name: new RegExp(`^${splitTarget}\\b`) }).first()).toBeVisible();
});
