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

      await choose(page, album, "Update settings…");
      const dialog = page.getByRole("dialog", { name: `Update settings for ${album}` });
      await expect(dialog.getByText("What to get")).toBeVisible();
      await dialog.getByRole("checkbox", { name: /^Stories/ }).click();
      await dialog.getByText("Photos", { exact: true }).click();
      await dialog.getByRole("button", { name: "Save", exact: true }).click();
      await expect(page.getByText(`Updates of ${album} take posts and stories, photos only from now on.`)).toBeVisible();
      expect((await stored("gallery.json")).accounts[album].take).toMatchObject({ content: ["stories", "posts"], media: "images" });

      // It opens on what was kept, and offers to use a change for this update only.
      await choose(page, album, "Update settings…");
      await expect(dialog.getByRole("checkbox", { name: /^Stories/ })).toBeChecked();
      await dialog.getByRole("checkbox", { name: /^Stories/ }).click();
      await expect(dialog.getByRole("button", { name: "Update once" })).toBeEnabled();
      await expect(dialog.getByRole("button", { name: "Save and update" })).toBeEnabled();
      await dialog.getByRole("button", { name: "Cancel" }).click();
    } finally {
      await removeAccount(album);
    }
  });
}

test("the search, status and site of the list are as they were after an album was opened", async ({ page }) => {
  const [x, instagram] = [`e2e_back_${nth}_x`, `e2e_back_${nth}_ig`];
  await page.addInitScript(() => localStorage.setItem("grabberx.library", JSON.stringify({ view: "table" })));
  await makeAccount(x, file);
  await makeAccount(instagram, file);
  const row = (name: string) => page.getByRole("row").filter({ hasText: name });
  const pick = async (label: string, option: string) => {
    await page.getByRole("combobox", { name: label, exact: true }).click();
    await page.getByRole("option", { name: option, exact: true }).click();
  };
  try {
    await visit(page, "/library");
    for (const [album, account] of [[x, "e2e_back_x"], [instagram, `https://www.instagram.com/${instagram}/`]] as const) {
      await row(album).click({ button: "right" });
      await page.getByRole("menuitem", { name: "Set account…" }).click();
      const set = page.getByRole("dialog", { name: `Set account of ${album}` });
      await set.getByRole("combobox", { name: "Account" }).fill(account);
      await set.getByRole("button", { name: "Save" }).click();
      await expect(set).toBeHidden();
    }
    const search = page.getByRole("searchbox", { name: "Find an account" });
    await search.fill(`e2e_back_${nth}`);
    await pick("Site", "Instagram");
    await pick("Status", "Needs update");
    await expect(row(x)).toHaveCount(0);
    await row(instagram).getByRole("link").first().click();
    await expect(page).toHaveURL(new RegExp(instagram));
    await page.getByRole("link", { name: "Library" }).first().click();
    await expect(row(instagram)).toBeVisible();
    await expect(row(x)).toHaveCount(0);
    await expect(search).toHaveValue(`e2e_back_${nth}`);
    await expect(page.getByRole("combobox", { name: "Site", exact: true })).toContainText("Instagram");
    await expect(page.getByRole("combobox", { name: "Status", exact: true })).toContainText("Needs update");
  } finally {
    await removeAccount(x);
    await removeAccount(instagram);
  }
});
