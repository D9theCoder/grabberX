import { stat, utimes } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { readArchiveEvidence, readArchiveTip } from "@/server/archive";
import { put, fileSandbox } from "@/test/kit";

const box = fileSandbox();

async function write(file: string, entries: string[], create = false): Promise<void> {
  const db = new DatabaseSync(file);
  try {
    // One transaction: every autocommit waits for the disk, and on the Windows CI runner ten of them once took 8 s.
    db.exec("BEGIN");
    if (create) db.exec("CREATE TABLE archive (entry TEXT PRIMARY KEY) WITHOUT ROWID");
    const insert = db.prepare("INSERT INTO archive (entry) VALUES (?)");
    for (const entry of entries) insert.run(entry);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
}

async function makeArchive(folder: string, entries: string[]): Promise<string> {
  const file = await put(box.media, `${folder}/archive.sqlite3`, "");
  await write(file, entries, true);
  return file;
}

describe("stories in an archive", () => {
  it("name the account's site, but are never its newest post", async () => {
    await makeArchive("storied", ["instagram100", "instagramstory_999"]);
    expect((await readArchiveTip(box.media, "storied"))?.instagramId).toBe("100");
    expect(await readArchiveEvidence(box.media, "storied")).toMatchObject({ sites: ["instagram"], stories: true });
    await makeArchive("posts-only", ["tiktok7300000000000000001_1_v1"]);
    expect(await readArchiveEvidence(box.media, "posts-only")).toEqual({ sites: ["tiktok"], other: false });
  });
});

describe("readArchiveTip", { timeout: 30_000 }, () => {
  it("reads each site's newest id without changing the archive, and again once gallery-dl has written to it", async () => {
    {
      const file = await makeArchive("mixed", [
        "twitter999_0_1",
        "twitter2120165612320411775_0_2",
        "twitter2120165612320411776_0_1",
        "twitter1900000000000000000_2120165612320411799_1",
        "instagram999",
        "instagram4033139353696657192",
        "fapellophoto_takomayuyi_999",
        "fapellovideo_takomayuyi_2466",
        "pixiv123456789_p0.jpg",
      ]);
      const before = await stat(file);
      expect(await readArchiveTip(box.media, "mixed")).toEqual({
        tweetId: "2120165612320411776",
        timelineId: "2120165612320411799",
        instagramId: "4033139353696657192",
        fapelloId: "2466",
        pixivId: "123456789",
      });
      expect((await stat(file)).mtimeMs).toBe(before.mtimeMs);
    }

    {
      const file = await makeArchive("growing", ["twitter100_0_1"]);
      expect((await readArchiveTip(box.media, "growing"))?.tweetId).toBe("100");
      // Unchanged: the remembered tip is still right.
      expect((await readArchiveTip(box.media, "growing"))?.tweetId).toBe("100");
      await write(file, ["twitter200_0_1"]);
      // Same-millisecond writes are possible on a fast disk, so make the change visible the way a later write would.
      const later = new Date(Date.now() + 5_000);
      await utimes(file, later, later);
      expect((await readArchiveTip(box.media, "growing"))?.tweetId).toBe("200");
    }
  });

  it("returns undefined for an archive that is unrecognized, empty, missing, corrupt, or outside the root", async () => {
    await makeArchive("bunkr_acct", ["bunkrAhgsJLvT_V9lN3nO8"]);
    await makeArchive("empty_acct", []);
    await put(box.media, "corrupt/archive.sqlite3", "not a sqlite file");
    for (const folder of ["bunkr_acct", "empty_acct", "missing", "corrupt", "../escape"]) {
      expect(await readArchiveTip(box.media, folder), folder).toBeUndefined();
    }
  });
});
