import { access, readdir, readFile, rm } from "node:fs/promises";
import type { Locator, Page } from "@playwright/test";
import { OTHER_LOOKS, chooseLook, expect, expectNoCrash, makeAccount, mediaPath, removeAccount, solidPng, stored, test, visit, withAccount } from "./helpers";

/** A folder the user makes for files of their own, and files added to a folder that is here (ADR-45). */
const exists = (...parts: string[]) => access(mediaPath(...parts)).then(() => true, () => false);
const card = (page: Page, name: string) => page.locator(`[data-album-id="${name}"]`);
const png = (name: string, color: [number, number, number] = [90, 90, 140]) => ({ name, mimeType: "image/png", buffer: solidPng(160, 120, color) });
const choose = (dialog: Locator, files: ReturnType<typeof png>[]) => dialog.locator("input[type=file]").first().setInputFiles(files);

async function openForm(page: Page): Promise<Locator> {
  await visit(page, "/library");
  // An empty library offers it in its own words, and any other in its menu.
  const offered = page.getByRole("button", { name: "add your own photos and videos" });
  const more = page.getByRole("button", { name: "More", exact: true });
  await expect(offered.or(more)).toBeVisible();
  if (await more.isVisible()) {
    await more.click();
    await page.getByRole("menuitem", { name: "New folder…" }).click();
  } else await offered.click();
  const dialog = page.getByRole("dialog", { name: "New folder" });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("makes a folder of the user's own photos, which has nothing to update", async ({ page }) => {
  const id = "e2e_own_whole";
  try {
    const dialog = await openForm(page);
    const save = dialog.getByRole("button", { name: "Save" });
    await expect(save).toBeDisabled();
    await dialog.getByLabel("Folder name").fill(id);
    // The account is asked for only once the folder is linked.
    await expect(dialog.getByRole("combobox", { name: "Account" })).toHaveCount(0);
    await choose(dialog, [png("20231104_153000.png"), png("b.png", [1, 2, 3]), png("same.png", [1, 2, 3])]);
    await expect(dialog.getByText(/^3 files/)).toBeVisible();
    await save.click();

    await expect(page).toHaveURL(new RegExp(`/library/${id}$`), { timeout: 30_000 });
    await expect(page.getByText("Your own files")).toBeVisible();
    await expect(page.locator("[data-index]")).toHaveCount(2);
    expect((await readdir(mediaPath(id, "Image"))).sort()).toEqual(["IMG_20231104_153000.png", "b.png"]);
    expect(await readdir(mediaPath(id))).not.toContain(".gather-parts");
    await expect(page.getByRole("button", { name: "Update", exact: true })).toHaveCount(0);
    expect((await stored("gallery.json")).accounts[id].own).toBe(true);

    // More files later, one of which is here already.
    await page.getByRole("button", { name: "Add files" }).click();
    const more = page.getByRole("dialog", { name: `Add files to ${id}` });
    await choose(more, [png("c.png", [9, 9, 9]), png("again.png", [1, 2, 3])]);
    await more.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(`Added 1 file to ${id}. 1 file was there already.`)).toBeVisible();
    await expect(page.locator("[data-index]")).toHaveCount(3);
    await expectNoCrash(page);
  } finally {
    await removeAccount(id);
  }
});

for (const look of OTHER_LOOKS) {
  test(`New folder and Add files open and save, in ${look}`, async ({ page }) => {
    const id = `e2e_own_${look}`;
    await chooseLook(page, look);
    try {
      const dialog = await openForm(page);
      await dialog.getByLabel("Folder name").fill(id);
      await choose(dialog, [png("a.png")]);
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(page).toHaveURL(new RegExp(`/library/${id}$`), { timeout: 30_000 });
      await page.getByRole("button", { name: "Add files" }).click();
      const more = page.getByRole("dialog", { name: `Add files to ${id}` });
      await choose(more, [png("b.png", [1, 2, 3])]);
      await more.getByRole("button", { name: "Save" }).click();
      await expect(page.locator("[data-index]")).toHaveCount(2);
    } finally {
      await removeAccount(id);
    }
  });
}

test("links a folder to an account, once, with the site a pasted link names", async ({ page }) => {
  const ids = ["e2e_own_linked", "e2e_own_twice"];
  try {
    let dialog = await openForm(page);
    const fill = async (name: string, account: string) => {
      await dialog.getByLabel("Folder name").fill(name);
      await dialog.getByRole("switch", { name: "Linked to an account" }).click();
      await dialog.getByRole("combobox", { name: "Account" }).fill(account);
      await choose(dialog, [png("a.png")]);
    };
    await fill(ids[0]!, "https://www.instagram.com/e2e.own.person/");
    await expect(dialog.getByRole("combobox", { name: "Account" })).toHaveValue("e2e.own.person");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page).toHaveURL(new RegExp(ids[0]!), { timeout: 30_000 });
    await expect(page.getByRole("button", { name: "Update", exact: true })).toBeEnabled();
    const marks = (await stored("gallery.json")).accounts[ids[0]!];
    expect(marks.source).toEqual({ site: "instagram", account: "e2e.own.person" });

    dialog = await openForm(page);
    await fill(ids[1]!, "instagram.com/E2E.Own.Person");
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("combobox", { name: "Account" })).toHaveAccessibleDescription(new RegExp(`already in your library, in "${ids[0]}"`));
    expect(await exists(ids[1]!)).toBe(false);
    // Nothing typed is lost.
    await expect(dialog.getByLabel("Folder name")).toHaveValue(ids[1]!);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
  } finally {
    for (const id of ids) await removeAccount(id);
  }
});

test("a big file arrives whole in parts, in a folder grabberX downloaded, and the archive stays as it was", async ({ page }) => {
  const id = "e2e_own_big";
  const film = Buffer.alloc(18 * 1024 * 1024, 7);
  await withAccount(id, { "Image/1800000000000000201_1.png": solidPng(), "archive.sqlite3": "as it was" }, async () => {
    await visit(page, "/library");
    await card(page, id).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Add files…" }).click();
    const dialog = page.getByRole("dialog", { name: `Add files to ${id}` });
    await choose(dialog, [{ name: "film.mp4", mimeType: "video/mp4", buffer: film }]);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(`Added 1 file to ${id}.`)).toBeVisible({ timeout: 30_000 });
    expect((await readFile(mediaPath(id, "Video", "film.mp4"))).equals(film)).toBe(true);
    expect(await readFile(mediaPath(id, "archive.sqlite3"), "utf8")).toBe("as it was");
  });
});

test("nothing is left of a folder whose files were all refused", async ({ page }) => {
  const id = "e2e_own_none";
  try {
    await page.route("**/api/library/files?*", (route) => route.fulfill({ status: 507, json: { ok: false, status: 507, error: "The library's drive is almost full." } }));
    const dialog = await openForm(page);
    await dialog.getByLabel("Folder name").fill(id);
    await choose(dialog, [png("a.png")]);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(dialog.getByRole("alert")).toHaveText("The library's drive is almost full.");
    await expect.poll(() => exists(id)).toBe(false);
  } finally {
    await rm(mediaPath(id), { recursive: true, force: true });
  }
});

test("a renamed folder gets its old name back with Undo", async ({ page }) => {
  const [old, renamed] = ["e2e_own_old", "e2e_own_new"];
  await makeAccount(old, { "Image/1800000000000000201_1.png": solidPng() });
  try {
    await visit(page, "/library");
    await card(page, old).click({ button: "right" });
    await page.getByRole("menuitem", { name: "Rename…" }).click();
    await page.getByLabel("New folder name").fill(renamed);
    await page.getByRole("button", { name: "Rename", exact: true }).click();
    await expect(card(page, renamed)).toBeVisible();
    await page.getByRole("button", { name: "Undo" }).click();
    await expect(card(page, old)).toBeVisible();
    await expect(card(page, renamed)).toHaveCount(0);
    expect(await exists(old, "Image", "1800000000000000201_1.png")).toBe(true);
  } finally {
    for (const id of [old, renamed]) await removeAccount(id);
  }
});
