import type { Page } from "@playwright/test";
import { LOOKS, OTHER_LOOKS, chooseLook, expect, expectNoCrash, makeAccount, removeAccount, solidPng, stored, test, visit } from "./helpers";

/** Whose posts an album holds (ADR-49), and what its updates get. */
const card = (page: Page, name: string) => page.locator(`[data-album-id="${name}"]`);
/** What is set stays with a folder's name, so a second try on the same server needs other names. */
const nth = Date.now().toString(36);
const file = { "Image/1800000000000000001_1.png": solidPng() };

async function choose(page: Page, album: string, item: string) {
  await card(page, album).click({ button: "right" });
  await page.getByRole("menuitem", { name: item }).click();
}

test("an album nobody knows the account of is asked about once, and is then called by its account", async ({ page }) => {
  const base = `e2e_who_${nth}`;
  const album = `${base}_instagram`;
  await makeAccount(album, file);
  try {
    await visit(page, `/library/${album}`);
    await expect(page.getByText("Which account is this?")).toBeVisible();
    await expect(page.getByRole("button", { name: "Update", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Close" }).click();
    await expect(page.getByText("Which account is this?")).toHaveCount(0);
    await page.getByRole("button", { name: "Set account…" }).click();
    const dialog = page.getByRole("dialog", { name: `Set account of ${album}` });
    await expect(dialog.getByRole("button", { name: "Save" })).toBeDisabled();
    await dialog.getByRole("combobox", { name: "Account" }).fill(`https://www.instagram.com/${base}/`);
    await expect(dialog.getByRole("combobox", { name: "Account" })).toHaveValue(base);
    await dialog.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(/reads the whole account once/)).toBeVisible();
    await expect(page.getByRole("button", { name: "Update", exact: true })).toBeVisible();
    expect((await stored("gallery.json")).accounts[album].source).toMatchObject({ site: "instagram", account: base });

    // The library shows the account and its site; the folder has the name it had, and both find it.
    await visit(page, "/library");
    await expect(card(page, album).locator("[data-site-tag]")).toContainText("IG");
    await expect(card(page, album)).toContainText(base);
    await expect(card(page, album).getByText(album, { exact: true })).toHaveCount(0);
    for (const typed of [album, base]) {
      await page.getByRole("searchbox").first().fill(typed);
      await expect(card(page, album)).toBeVisible();
    }
    await expectNoCrash(page);
  } finally {
    await removeAccount(album);
  }
});

for (const look of OTHER_LOOKS) {
  test(`Set account opens, saves and shows the site's tag, in ${look}`, async ({ page }) => {
    const album = `e2e_${look[0]}_${nth}`;
    await chooseLook(page, look);
    await makeAccount(album, file);
    try {
      await visit(page, "/library");
      await choose(page, album, "Set account…");
      const dialog = page.getByRole("dialog", { name: `Set account of ${album}` });
      await dialog.getByRole("combobox", { name: "Account" }).fill(album);
      await dialog.getByRole("button", { name: "Save" }).click();
      await expect(page.getByText(/reads the whole account once/)).toBeVisible();
      await expect(card(page, album).locator("[data-site-tag]")).toBeVisible();
    } finally {
      await removeAccount(album);
    }
  });
}

for (const look of LOOKS) {
  test(`what updates get is chosen for an account and kept, in ${look}`, async ({ page }) => {
    const album = `e2e_take_${look}_${nth}`;
    await chooseLook(page, look);
    await makeAccount(album, file);
    try {
      await visit(page, "/library");
      await choose(page, album, "Set account…");
      const set = page.getByRole("dialog", { name: `Set account of ${album}` });
      await set.getByRole("combobox", { name: "Account" }).fill(`https://www.instagram.com/${album}/`);
      await set.getByRole("button", { name: "Save" }).click();
      await expect(card(page, album).locator("[data-site-tag]")).toBeVisible();

      await choose(page, album, "Update with limits…");
      const dialog = page.getByRole("dialog", { name: `Update ${album} with limits` });
      await expect(dialog.getByText("What to get")).toBeVisible();
      await dialog.getByRole("checkbox", { name: /^Stories/ }).click();
      await dialog.getByText("Photos", { exact: true }).click();
      await dialog.getByRole("button", { name: "Save only" }).click();
      await expect(page.getByText(`Updates of ${album} take posts and stories, photos only from now on.`)).toBeVisible();
      expect((await stored("gallery.json")).accounts[album].take).toMatchObject({ content: ["stories", "posts"], media: "images" });

      // It opens on what was kept, and a choice for once has no "Save only".
      await choose(page, album, "Update with limits…");
      await expect(dialog.getByRole("checkbox", { name: /^Stories/ })).toBeChecked();
      await dialog.getByRole("checkbox", { name: /^Stories/ }).click();
      await dialog.getByRole("checkbox", { name: /^Only this time/ }).click();
      await expect(dialog.getByRole("button", { name: "Save only" })).toHaveCount(0);
      await dialog.getByRole("button", { name: "Cancel" }).click();
    } finally {
      await removeAccount(album);
    }
  });
}
