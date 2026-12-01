import { mkdir, mkdtemp, rm, stat, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import sharp from "sharp";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as getDims } from "@/app/api/media/dims/route";
import {
  completeAccountMeta,
  getAccountCard,
  knownAccountMeta,
  listAccountMedia,
  listFavorites,
  resetGalleryMediaCache,
} from "@/server/gallery-media";
import { markSeen, recordOpened, saveResume, setFavorites } from "@/server/gallery-state";
import { MediaPathError } from "@/server/media";
import { recordDuration, resetMediaIndexMemory } from "@/server/media-index";
import { saveSettings } from "@/server/store";

vi.mock("@/server/run-queue", () => ({
  runQueue: { findActive: vi.fn() },
}));

let sandbox = "";
let media = "";

beforeEach(async () => {
  if (sandbox === "") sandbox = await mkdtemp(join(tmpdir(), "gather-gallery-media-"));
  process.env.GATHER_HOME = await mkdtemp(join(sandbox, "home-"));
  media = await mkdtemp(join(sandbox, "media-"));
  await saveSettings({ mediaRoot: media });
  resetGalleryMediaCache();
  resetMediaIndexMemory();
});

afterAll(async () => {
  resetMediaIndexMemory();
  delete process.env.GATHER_HOME;
  if (sandbox) await rm(sandbox, { recursive: true, force: true });
});

async function touch(path: string, content = "x"): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content);
}

/** A folder's mtime has the file system's clock granularity; a change in the same tick would not show. */
const tick = () => new Promise((resolve) => setTimeout(resolve, 40));

const paths = async (account: string) => (await listAccountMedia(account)).map((item) => item.path).sort();

const OLDER = "1700000000000000000";
const NEWER = "1800000000000000000";

describe("listAccountMedia", () => {
  it("walks every folder of the account, skipping dot folders, sidecars and leftovers", async () => {
    await touch(join(media, "a", "Image", "2025", "1.jpg"), "1234");
    await touch(join(media, "a", "Video", "2.mp4"));
    await touch(join(media, "a", "Image", "notes.json"));
    await touch(join(media, "a", "Image", "3.jpg.part"));
    await touch(join(media, "a", "Image", ".hidden", "4.jpg"));
    await touch(join(media, "a", "export", "5.jpg"));
    await touch(join(media, "a", "loose.jpg"));

    expect(await paths("a")).toEqual(["Image/2025/1.jpg", "Video/2.mp4", "export/5.jpg", "loose.jpg"]);
    const item = (await listAccountMedia("a")).find((entry) => entry.name === "1.jpg")!;
    const info = await stat(join(media, "a", "Image", "2025", "1.jpg"));
    expect(item).toEqual({
      path: "Image/2025/1.jpg",
      name: "1.jpg",
      size: 4,
      mtimeMs: info.mtimeMs,
      addedAt: info.birthtimeMs || info.mtimeMs,
      kind: "image",
    });
  });

  it("walks the whole folder otherwise", async () => {
    await touch(join(media, "flat", "1.jpg"));
    await touch(join(media, "flat", "deep", "2.webm"));
    await touch(join(media, "flat", "archive.sqlite3"));
    expect(await paths("flat")).toEqual(["1.jpg", "deep/2.webm"]);
  });

  it("never follows a junction out of the account", async () => {
    const outside = join(sandbox, "outside");
    await touch(join(outside, "secret.jpg"));
    await touch(join(media, "a", "Image", "1.jpg"));
    await symlink(outside, join(media, "a", "Image", "link"), "junction");
    await symlink(outside, join(media, "a", "Video"), "junction");
    expect(await paths("a")).toEqual(["Image/1.jpg"]);
  });

  it("refuses a bad or missing account", async () => {
    await expect(listAccountMedia("..")).rejects.toBeInstanceOf(MediaPathError);
    await expect(listAccountMedia("src")).rejects.toBeInstanceOf(MediaPathError);
    await expect(listAccountMedia("nobody")).rejects.toBeInstanceOf(MediaPathError);
    await touch(join(media, "afile"));
    await expect(listAccountMedia("afile")).rejects.toBeInstanceOf(MediaPathError);
  });

  it("sees files added and removed in a nested folder", async () => {
    await touch(join(media, "a", "Image", "2025", "1.jpg"));
    expect(await paths("a")).toEqual(["Image/2025/1.jpg"]);
    await tick();
    await touch(join(media, "a", "Image", "2025", "2.jpg"));
    expect(await paths("a")).toEqual(["Image/2025/1.jpg", "Image/2025/2.jpg"]);
    await tick();
    await unlink(join(media, "a", "Image", "2025", "1.jpg"));
    expect(await paths("a")).toEqual(["Image/2025/2.jpg"]);
  });
});

describe("getAccountCard", () => {
  it("counts files, new files, favorites on disk and picks covers from the newest posts", async () => {
    await touch(join(media, "a", "Image", `${OLDER}_1.jpg`), "11");
    await touch(join(media, "a", "Image", `${NEWER}_2.jpg`), "22");
    await touch(join(media, "a", "Image", `${NEWER}_1.jpg`), "33");
    await touch(join(media, "a", "Video", `${OLDER}_2.mp4`), "videos");
    await setFavorites("a", [OLDER, "1111111111111111111"], true);
    await markSeen("a", Date.now() - 60_000);

    const card = await getAccountCard("a", "x");
    expect(card).toMatchObject({
      folder: "a",
      images: 3,
      videos: 1,
      bytes: 12,
      videoBytes: 6,
      newCount: 4,
      favoriteCount: 1,
    });
    expect(card.openedAt).toBeUndefined();
    expect(card.latestAddedAt).toBeGreaterThan(0);
    expect(card.covers.map((item) => item.name)).toEqual([`${NEWER}_1.jpg`, `${OLDER}_1.jpg`]);

    await markSeen("a", Date.now() + 60_000);
    await recordOpened("a", 123);
    expect(await getAccountCard("a", "x")).toMatchObject({ newCount: 0, openedAt: 123 });
  });
});

describe("account metadata", () => {
  it("keys results by path and keeps the index of files it was not asked about", async () => {
    const image = (path: string, width: number) =>
      sharp({ create: { width, height: 10, channels: 3, background: "#808080" } }).jpeg().toFile(path);
    await mkdir(join(media, "a", "Image", "2025"), { recursive: true });
    await image(join(media, "a", "Image", "1.jpg"), 20);
    await image(join(media, "a", "Image", "2.jpg"), 30);
    await image(join(media, "a", "Image", "2025", "1.jpg"), 40);
    await touch(join(media, "a", "Image", "3.mp4"));
    const items = await listAccountMedia("a");
    expect(await knownAccountMeta("a", items)).toEqual({ dimensions: {}, durations: {} });

    await recordDuration(join(media, "a", "Image"), items.find((item) => item.name === "3.mp4")!, 12);
    await completeAccountMeta("a", items);
    const one = items.filter((item) => item.path === "Image/1.jpg");
    expect(await completeAccountMeta("a", one)).toEqual({ dimensions: { "Image/1.jpg": [20, 10] }, durations: {} });

    expect(await knownAccountMeta("a", items)).toEqual({
      dimensions: { "Image/1.jpg": [20, 10], "Image/2.jpg": [30, 10], "Image/2025/1.jpg": [40, 10] },
      durations: { "Image/3.mp4": 12 },
    });
  });
});

describe("listFavorites", () => {
  it("returns only accounts with a favorite still on disk, and only those posts' files", async () => {
    for (const account of ["a", "b", "c"]) {
      await touch(join(media, account, "archive.sqlite3"));
      await touch(join(media, account, "Image", `${OLDER}_1.jpg`));
      await touch(join(media, account, "Image", `${NEWER}_1.jpg`));
    }
    await setFavorites("a", [NEWER], true);
    await setFavorites("c", ["1111111111111111111"], true);

    const groups = await listFavorites();
    expect(groups.map((group) => group.account)).toEqual(["a"]);
    expect(groups[0]!.items.map((item) => item.path)).toEqual([`Image/${NEWER}_1.jpg`]);
    expect(groups[0]!.meta).toEqual({ dimensions: {}, durations: {} });
    expect(groups[0]!.resume).toEqual({});
  });

  it("carries resume points only for the files it returns", async () => {
    await touch(join(media, "a", "archive.sqlite3"));
    await touch(join(media, "a", "Video", `${OLDER}_1.mp4`));
    await touch(join(media, "a", "Video", `${NEWER}_1.mp4`));
    await setFavorites("a", [NEWER], true);
    await saveResume("a", `Video/${NEWER}_1.mp4`, 20, 60);
    await saveResume("a", `Video/${OLDER}_1.mp4`, 30, 60);

    const [group] = await listFavorites();
    expect(group!.resume).toEqual({ [`Video/${NEWER}_1.mp4`]: { position: 20, duration: 60 } });
  });
});

describe("/api/media/dims?all=1", () => {
  const get = (query: string) => getDims(new Request(`http://127.0.0.1:3210/api/media/dims?${query}`));

  it("returns a whole account's sizes keyed by path", async () => {
    await mkdir(join(media, "a", "Image", "2025"), { recursive: true });
    await sharp({ create: { width: 40, height: 10, channels: 3, background: "#808080" } })
      .jpeg()
      .toFile(join(media, "a", "Image", "2025", "1.jpg"));
    expect(await (await get("account=a&all=1")).json()).toEqual({
      ok: true,
      dimensions: { "Image/2025/1.jpg": [40, 10] },
      durations: {},
    });
    expect((await get("account=nobody&all=1")).status).toBe(404);
    expect((await get("account=..&all=1")).status).toBe(400);
  });
});
