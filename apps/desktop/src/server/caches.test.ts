import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getAccountMarks, setFavorites } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { getSettings, saveSettings } from "@/server/store";
import { cachedThumbnail, getThumbnail, pruneThumbCache } from "@/server/thumbs";

let sandbox = "";
let home = "";
let media = "";

/** Long enough that what is read next gets cached, so the test sees the cache being dropped. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-caches-"));
  home = join(sandbox, "home");
  process.env.GATHER_HOME = home;
  media = join(sandbox, "library");
  await mkdir(media, { recursive: true });
  await saveSettings({ mediaRoot: media });
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  await rm(sandbox, { recursive: true, force: true });
});

describe("cached settings", () => {
  it("see a save and a hand edit", async () => {
    await saveSettings({ concurrency: 2 });
    await settle();
    expect((await getSettings()).concurrency).toBe(2);
    await saveSettings({ concurrency: 3 });
    expect((await getSettings()).concurrency).toBe(3);
    await settle();
    expect((await getSettings()).concurrency).toBe(3);
    await writeFile(join(home, "settings.json"), JSON.stringify({ mediaRoot: media, concurrency: 1 }));
    expect((await getSettings()).concurrency).toBe(1);
  });

  it("can't be changed through what a caller got", async () => {
    await saveSettings({ pausedAccounts: ["one"] });
    await settle();
    const first = await getSettings();
    first.pausedAccounts.push("two");
    first.cookies.browser = "edge";
    const second = await getSettings();
    expect(second.pausedAccounts).toEqual(["one"]);
    expect(second.cookies.browser).toBe("firefox");
  });
});

describe("cached gallery marks", () => {
  it("see a favorite and a hand edit", async () => {
    await setFavorites("acct", ["1"], true);
    expect((await getAccountMarks("acct")).favorites).toEqual(["1"]);
    await setFavorites("acct", ["2"], true);
    expect((await getAccountMarks("acct")).favorites).toEqual(["1", "2"]);
    await settle();
    await writeFile(join(home, "gallery.json"), JSON.stringify({ baseline: 1, accounts: { acct: { favorites: ["9"] } } }));
    expect((await getAccountMarks("acct")).favorites).toEqual(["9"]);
  });
});

describe("cached account list", () => {
  const folders = async () => (await listAccounts()).map((account) => [account.folder, account.layout]);

  it("follows folders that are added, changed, renamed and removed", async () => {
    await mkdir(join(media, "first", "Image"), { recursive: true });
    await writeFile(join(media, "first", "archive.sqlite3"), "db");
    await settle();
    expect(await folders()).toEqual([["first", "byType"]]);

    await mkdir(join(media, "first", "Image", "2025"));
    expect(await folders()).toEqual([["first", "byTypeYear"]]);

    await mkdir(join(media, "second"));
    await settle();
    expect(await folders()).toEqual([["first", "byTypeYear"]]);
    await writeFile(join(media, "second", "archive.sqlite3"), "db");
    expect(await folders()).toEqual([
      ["first", "byTypeYear"],
      ["second", "unknown"],
    ]);

    await settle();
    await rename(join(media, "second"), join(media, "third"));
    expect((await folders()).map(([folder]) => folder)).toEqual(["first", "third"]);

    await rm(join(media, "third"), { recursive: true });
    expect((await folders()).map(([folder]) => folder)).toEqual(["first"]);
  });

  it("reads the archive's time every time", async () => {
    await settle();
    await listAccounts();
    const when = new Date("2025-01-02T03:04:05.000Z");
    await utimes(join(media, "first", "archive.sqlite3"), when, when);
    expect((await listAccounts())[0]!.lastRunAt).toBe(when.toISOString());
  });
});

describe("thumbnails held in memory", () => {
  it("are dropped with their file when the cache is pruned", async () => {
    const photo = join(sandbox, "photo.png");
    await writeFile(photo, await sharp({ create: { width: 32, height: 32, channels: 3, background: "#369" } }).png().toBuffer());
    const file = { size: 1, mtimeMs: 1 };
    const made = await getThumbnail(photo, 480, file);
    expect(made).not.toBeNull();
    expect(await cachedThumbnail(photo, 480, file)).toEqual(made);
    await pruneThumbCache(0);
    expect(await cachedThumbnail(photo, 480, file)).toBeNull();
    // And the next write finds its folder even after someone deleted it.
    await rm(join(home, "thumbs"), { recursive: true, force: true });
    expect(await getThumbnail(photo, 480, file)).not.toBeNull();
  });
});
