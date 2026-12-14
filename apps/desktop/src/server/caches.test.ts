import { mkdir, rename, rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { beforeAll, describe, expect, it } from "vitest";
import { getAccountMarks, setFavorites } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { getSettings, saveSettings } from "@/server/store";
import { cachedThumbnail, getThumbnail, pruneThumbCache } from "@/server/thumbs";
import { put, fileSandbox } from "@/test/kit";

const box = fileSandbox();

/** Long enough that what is read next gets cached, so the test sees the cache being dropped. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 80));

beforeAll(() => saveSettings({ mediaRoot: box.media }).then(() => {}));

describe("cached settings", () => {
  it("see a save and a hand edit", async () => {
    const concurrency = async () => (await getSettings()).concurrency;
    await saveSettings({ concurrency: 2 });
    await settle();
    expect(await concurrency()).toBe(2);
    await saveSettings({ concurrency: 3 });
    expect(await concurrency()).toBe(3);
    await settle();
    expect(await concurrency()).toBe(3);
    await writeFile(join(box.home, "settings.json"), JSON.stringify({ mediaRoot: box.media, concurrency: 1 }));
    expect(await concurrency()).toBe(1);
  });

  it("can't be changed through what a caller got", async () => {
    await saveSettings({ pausedAccounts: ["one"] });
    await settle();
    const first = await getSettings();
    first.pausedAccounts.push("two");
    first.cookies.browser = "edge";
    expect(await getSettings()).toMatchObject({ pausedAccounts: ["one"], cookies: { browser: "firefox" } });
  });
});

describe("cached gallery marks", () => {
  it("see a favorite and a hand edit", async () => {
    const favorites = async () => (await getAccountMarks("acct")).favorites;
    await setFavorites("acct", ["1"], true);
    expect(await favorites()).toEqual(["1"]);
    await setFavorites("acct", ["2"], true);
    expect(await favorites()).toEqual(["1", "2"]);
    await settle();
    await writeFile(join(box.home, "gallery.json"), JSON.stringify({ baseline: 1, accounts: { acct: { favorites: ["9"] } } }));
    expect(await favorites()).toEqual(["9"]);
  });
});

describe("cached account list", () => {
  const folders = async () => (await listAccounts()).map((account) => [account.folder, account.layout]);
  const at = (path: string) => join(box.media, path);

  it("follows folders that are added, changed, renamed and removed, and reads the archive's time every time", async () => {
    await mkdir(at("first/Image"), { recursive: true });
    await put(box.media, "first/archive.sqlite3");
    await settle();
    expect(await folders()).toEqual([["first", "byType"]]);
    await mkdir(at("first/Image/2025"));
    expect(await folders()).toEqual([["first", "byTypeYear"]]);

    await mkdir(at("second"));
    await settle();
    expect(await folders()).toEqual([["first", "byTypeYear"]]);
    await put(box.media, "second/archive.sqlite3");
    expect(await folders()).toEqual([["first", "byTypeYear"], ["second", "unknown"]]);

    await settle();
    await rename(at("second"), at("third"));
    expect((await folders()).map(([folder]) => folder)).toEqual(["first", "third"]);
    await rm(at("third"), { recursive: true });
    expect((await folders()).map(([folder]) => folder)).toEqual(["first"]);

    await settle();
    await listAccounts();
    const when = new Date("2025-01-02T03:04:05.000Z");
    await utimes(at("first/archive.sqlite3"), when, when);
    expect((await listAccounts())[0]!.lastRunAt).toBe(when.toISOString());
  });
});

describe("thumbnails held in memory", () => {
  it("are dropped with their file when the cache is pruned", async () => {
    const png = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#369" } }).png().toBuffer();
    const photo = await put(box.root, "photo.png", png);
    const file = { size: 1, mtimeMs: 1 };
    const made = await getThumbnail(photo, 480, file);
    expect(made).not.toBeNull();
    expect(await cachedThumbnail(photo, 480, file)).toEqual(made);
    await pruneThumbCache(0);
    expect(await cachedThumbnail(photo, 480, file)).toBeNull();
    // And the next write finds its folder even after someone deleted it.
    await rm(join(box.home, "thumbs"), { recursive: true, force: true });
    expect(await getThumbnail(photo, 480, file)).not.toBeNull();
  });
});
