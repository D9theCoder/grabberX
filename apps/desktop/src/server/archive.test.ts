import { mkdir, mkdtemp, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readArchiveTip } from "@/server/archive";

let root = "";

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "gather-archive-"));
});

afterAll(async () => {
  if (root) await rm(root, { recursive: true, force: true });
});

async function makeArchive(folder: string, entries: string[]): Promise<string> {
  const dir = join(root, folder);
  await mkdir(dir, { recursive: true });
  const file = join(dir, "archive.sqlite3");
  const db = new DatabaseSync(file);
  try {
    // One transaction: every autocommit waits for the disk, and on the Windows CI runner ten of them once took 8 s.
    db.exec("BEGIN");
    db.exec("CREATE TABLE archive (entry TEXT PRIMARY KEY) WITHOUT ROWID");
    const insert = db.prepare("INSERT INTO archive (entry) VALUES (?)");
    for (const entry of entries) insert.run(entry);
    db.exec("COMMIT");
  } finally {
    db.close();
  }
  return file;
}

describe("readArchiveTip", { timeout: 30_000 }, () => {
  it("reads Twitter, Instagram, Fapello, and Pixiv tips numerically without modifying the archive", async () => {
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

    const tip = await readArchiveTip(root, "mixed");

    const after = await stat(file);
    expect(tip).toEqual({
      tweetId: "2120165612320411776",
      timelineId: "2120165612320411799",
      instagramId: "4033139353696657192",
      fapelloId: "2466",
      pixivId: "123456789",
    });
    expect(after.mtimeMs).toBe(before.mtimeMs);
  });

  it("returns undefined for unrecognized or empty archives", async () => {
    await makeArchive("bunkr_acct", ["bunkrAhgsJLvT_V9lN3nO8"]);
    await makeArchive("empty_acct", []);

    expect(await readArchiveTip(root, "bunkr_acct")).toBeUndefined();
    expect(await readArchiveTip(root, "empty_acct")).toBeUndefined();
  });

  it("reads the archive again once gallery-dl has written to it", async () => {
    const file = await makeArchive("growing", ["twitter100_0_1"]);
    expect((await readArchiveTip(root, "growing"))?.tweetId).toBe("100");
    // Unchanged: the remembered tip is still right.
    expect((await readArchiveTip(root, "growing"))?.tweetId).toBe("100");

    const db = new DatabaseSync(file);
    try {
      db.prepare("INSERT INTO archive (entry) VALUES (?)").run("twitter200_0_1");
    } finally {
      db.close();
    }
    // Same-millisecond writes are possible on a fast disk, so make the change visible the way a later write would.
    const later = new Date(Date.now() + 5_000);
    await utimes(file, later, later);

    expect((await readArchiveTip(root, "growing"))?.tweetId).toBe("200");
  });

  it("returns undefined gracefully when the archive is missing, corrupt, or invalid", async () => {
    await mkdir(join(root, "corrupt"), { recursive: true });
    await writeFile(join(root, "corrupt", "archive.sqlite3"), "not a sqlite file", "utf8");

    expect(await readArchiveTip(root, "missing")).toBeUndefined();
    expect(await readArchiveTip(root, "corrupt")).toBeUndefined();
    expect(await readArchiveTip(root, "../escape")).toBeUndefined();
  });
});
