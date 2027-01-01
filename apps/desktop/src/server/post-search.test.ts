import { rm } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { SNOWFLAKES } from "@grabberx/shared/lib/post-info";
import { closeCaptions } from "@/server/caption-index";
import { moveAccountFolder } from "@/server/library";
import { phoneAccounts } from "@/server/phone-sync";
import { searchPosts } from "@/server/post-search";
import { saveRun } from "@/server/store";
import { fileSandbox, jobSpec, put, runOf } from "@/test/kit";

const box = fileSandbox();
afterAll(closeCaptions);
const idAt = (date: string) => ((BigInt(Date.parse(date)) - SNOWFLAKES.x.epoch) << SNOWFLAKES.x.shift).toString();
const [spring, summer] = [idAt("2025-03-10T12:00:00Z"), idAt("2025-07-10T12:00:00Z")];

async function post(account: string, id: string, caption: string | null, files = 1): Promise<void> {
  for (let n = 1; n <= files; n += 1) {
    await put(box.media, `${account}/Image/${id}_${n}.jpg`);
    if (caption !== null) await put(box.media, `${account}/Image/${id}_${n}.jpg.json`, JSON.stringify({ category: "twitter", tweet_id: Number(id), content: caption }));
  }
}

const found = async (query: string) => {
  // On a loaded CI runner the first SQLite index build can pass `PATIENCE_MS`; retry joins the same read.
  let result = await searchPosts(query);
  while (result?.reading) result = await searchPosts(query);
  return result && result.groups.map(({ account, items }) => [account, ...items.map((item) => item.name).sort()]).sort();
};

describe("searchPosts", () => {
  it("finds posts by caption and date, keeps up with the files, and follows a rename", async () => {
    for (const account of ["ann", "ben"]) {
      await put(box.media, `${account}/archive.sqlite3`);
      await saveRun(runOf(`2026-01-01T00-00-00_${account}`, jobSpec({ account })));
    }
    // A folder the app can't open by its name must not end the search in all the others.
    await put(box.media, "old photos, 2019/archive.sqlite3");
    await post("ann", spring, "Golden sunset at the beach 50% off", 2);
    await post("ann", summer, null);
    await post("ben", summer, "夕焼けの写真");

    expect(await searchPosts(" ")).toBeNull();
    expect(await found("SUNSET beach")).toEqual([["ann", `${spring}_1.jpg`, `${spring}_2.jpg`]]);
    expect(await found("夕焼け")).toEqual([["ben", `${summer}_1.jpg`]]);
    // Shorter than a trigram, and a character LIKE gives a meaning.
    expect(await found("写真")).toEqual([["ben", `${summer}_1.jpg`]]);
    expect(await found("50%")).toEqual([["ann", `${spring}_1.jpg`, `${spring}_2.jpg`]]);
    expect(await found("5_%")).toEqual([]);
    expect(await found("2025-07")).toEqual([["ann", `${summer}_1.jpg`], ["ben", `${summer}_1.jpg`]]);
    expect(await found("sunset 2025-07")).toEqual([]);

    await moveAccountFolder("ben", "bob");
    await rm(join(box.media, "ann/Image"), { recursive: true });
    await post("bob", spring, "A new sunset");
    expect(await found("sunset")).toEqual([["bob", `${spring}_1.jpg`]]);
    expect(await found("夕焼け")).toEqual([["bob", `${summer}_1.jpg`]]);

    expect((await phoneAccounts()).map(({ folder }) => folder).sort()).toEqual(["ann", "bob"]);
    await post("old photos, 2019", summer, "A last sunset");
    await moveAccountFolder("old photos, 2019", "old_photos");
    expect(await found("last sunset")).toEqual([["old_photos", `${summer}_1.jpg`]]);
    for (const outside of ["../home", "a/b", "..", "C:x"]) await expect(moveAccountFolder(outside, "in")).rejects.toThrow("isn't a folder");
  }, 20_000);
});
