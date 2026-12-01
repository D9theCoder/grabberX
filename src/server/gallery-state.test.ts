import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  accountSite,
  forgetFile,
  getAccountMarks,
  markSeen,
  recordOpened,
  renameAccountState,
  saveResume,
  setFavorites,
} from "@/server/gallery-state";

let sandbox = "";
let home = "";

beforeEach(async () => {
  if (sandbox === "") sandbox = await mkdtemp(join(tmpdir(), "gather-gallery-state-"));
  home = await mkdtemp(join(sandbox, "home-"));
  process.env.GATHER_HOME = home;
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

const file = () => join(home, "gallery.json");

describe("baseline", () => {
  it("is written on first use and shared by every account never marked", async () => {
    const before = Date.now();
    const all = await Promise.all(["a", "b", "c"].map(getAccountMarks));
    const { baseline } = JSON.parse(await readFile(file(), "utf8")) as { baseline: number };
    expect(baseline).toBeGreaterThanOrEqual(before);
    expect(all.map((marks) => marks.seenAt)).toEqual([baseline, baseline, baseline]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await getAccountMarks("a")).seenAt).toBe(baseline);
    expect(all[0]).toEqual({ seenAt: baseline, favorites: [], resume: {} });
  });
});

describe("marks", () => {
  it("keeps favorites, seen and opened times, ignoring case on Windows", async () => {
    await setFavorites("Alice", ["1", "2"], true);
    await setFavorites("Alice", ["1"], false);
    await markSeen("Alice", 500);
    await recordOpened("Alice", 700);
    const name = process.platform === "win32" ? "alice" : "Alice";
    expect(await getAccountMarks(name)).toEqual({ seenAt: 500, openedAt: 700, favorites: ["2"], resume: {} });
  });

  it("remembers an account's site for when run history no longer says", async () => {
    expect(await accountSite("insta", undefined)).toBeUndefined();
    expect(await accountSite("insta", "instagram")).toBe("instagram");
    expect(await accountSite("insta", undefined)).toBe("instagram");
    await renameAccountState("insta", "renamed");
    expect(await accountSite("renamed", undefined)).toBe("instagram");
    expect((await getAccountMarks("renamed")).site).toBe("instagram");
  });

  it("loses nothing when writes overlap", async () => {
    await Promise.all(Array.from({ length: 20 }, (_, index) => setFavorites("a", [String(index)], true)));
    expect((await getAccountMarks("a")).favorites).toHaveLength(20);
  });

  it("treats folder names that exist on Object as ordinary accounts", async () => {
    expect((await getAccountMarks("constructor")).favorites).toEqual([]);
    await setFavorites("__proto__", ["1"], true);
    expect((await getAccountMarks("__proto__")).favorites).toEqual(["1"]);
  });
});

describe("saveResume", () => {
  const resume = async () => (await getAccountMarks("a")).resume;

  it("keeps a position in the middle and clears it near either end", async () => {
    await saveResume("a", "Video/1.mp4", 40, 100);
    expect(await resume()).toEqual({ "Video/1.mp4": { position: 40, duration: 100 } });
    await saveResume("a", "Video/1.mp4", 4.9, 100);
    expect(await resume()).toEqual({});
    await saveResume("a", "Video/1.mp4", 95, 100);
    expect(await resume()).toEqual({ "Video/1.mp4": { position: 95, duration: 100 } });
    await saveResume("a", "Video/1.mp4", 95.1, 100);
    expect(await resume()).toEqual({});
  });

  it("ignores values that are not numbers", async () => {
    await saveResume("a", "Video/1.mp4", 40, 100);
    await saveResume("a", "Video/1.mp4", Number.NaN, 100);
    await saveResume("a", "Video/1.mp4", 10, 0);
    expect((await resume())["Video/1.mp4"]?.position).toBe(40);
  });
});

describe("forgetFile and rename", () => {
  it("drops the file's resume point and a favorite stored under its path, but not a post's", async () => {
    await setFavorites("a", ["Image/cat.jpg", "123456"], true);
    await saveResume("a", "Image/cat.jpg", 20, 100);
    await forgetFile("a", "Image/cat.jpg");
    const marks = await getAccountMarks("a");
    expect(marks.favorites).toEqual(["123456"]);
    expect(marks.resume).toEqual({});
  });

  it("moves marks with a folder and survives a case-only rename", async () => {
    await setFavorites("old", ["1"], true);
    await setFavorites("new", ["stale"], true);
    await renameAccountState("old", "new");
    expect((await getAccountMarks("new")).favorites).toEqual(["1"]);
    expect((await getAccountMarks("old")).favorites).toEqual([]);
    await renameAccountState("new", "New");
    expect((await getAccountMarks("New")).favorites).toEqual(["1"]);
  });
});

describe("a damaged file", () => {
  it("reads as empty without being touched, and is kept aside on the next write", async () => {
    await mkdir(home, { recursive: true });
    await writeFile(file(), "{ not json");
    expect((await getAccountMarks("a")).favorites).toEqual([]);
    expect(await readFile(file(), "utf8")).toBe("{ not json");

    await setFavorites("a", ["1"], true);
    expect((await getAccountMarks("a")).favorites).toEqual(["1"]);
    const aside = (await readdir(home)).find((name) => name.startsWith("gallery.json.corrupt-"));
    expect(await readFile(join(home, aside!), "utf8")).toBe("{ not json");
  });
});
