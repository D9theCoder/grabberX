import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { downloadName } from "@grabberx/shared/lib/smooth-cache";
import { clearCopies, copyKey, findCopy, listCopies, partPath, publishCopy, saveCacheSettings, sweepCopies } from "@/server/smooth/cache";
import type { CopyMeta } from "@/server/smooth/cache";
import { saveSettings } from "@/server/store";

let sandbox = "";

const DAY = 86_400_000;

beforeAll(async () => {
  sandbox = await mkdtemp(join(tmpdir(), "gather-smooth-cache-"));
  process.env.GATHER_HOME = join(sandbox, "home");
  const media = join(sandbox, "library");
  await mkdir(join(media, "someone", "Video"), { recursive: true });
  for (const name of ["a.mp4", "b.mp4", "c.mp4"]) await writeFile(join(media, "someone", "Video", name), "video");
  await saveSettings({ mediaRoot: media });
});

afterAll(async () => {
  delete process.env.GATHER_HOME;
  await rm(sandbox, { recursive: true, force: true });
});

beforeEach(async () => {
  await saveCacheSettings({ limitGB: 1000, days: 0 });
  await clearCopies();
});

/** Saves a copy of `name` of `bytes` bytes, last watched `ago` milliseconds back. */
async function keep(name: string, bytes: number, ago = 0, more: Partial<CopyMeta> = {}): Promise<string> {
  const base = more.base ?? name;
  const fps = more.fps ?? 60;
  const key = copyKey(base.charCodeAt(0).toString(16).padStart(40, "0"), fps);
  const part = await partPath(key);
  await writeFile(part, Buffer.alloc(bytes));
  const at = Date.now() - ago;
  await publishCopy(part, key, { account: "someone", path: `Video/${name}`, version: "1", madeWith: "RIFE 4.26, 60 fps", createdAt: at, watchedAt: at, ...more, base: key.slice(0, 40), fps });
  return key;
}

const paths = async () => (await listCopies()).map((copy) => copy.path).sort();

describe("saved smoothed videos", () => {
  it("go once they haven't been watched for the days set, and stay when the days are 0", async () => {
    await keep("a.mp4", 10, 8 * DAY);
    await keep("b.mp4", 10, 6 * DAY);
    await sweepCopies();
    expect(await paths()).toEqual(["Video/a.mp4", "Video/b.mp4"]);
    await saveCacheSettings({ limitGB: 1000, days: 7 });
    expect(await paths()).toEqual(["Video/b.mp4"]);
  });

  it("over the limit, lose the longest unwatched, never the one watched last", async () => {
    await keep("a.mp4", 70 * 1024 * 1024, 2 * DAY);
    await keep("b.mp4", 70 * 1024 * 1024, DAY);
    // 0.1 GB, the smallest limit there is, holds one of the two.
    await saveCacheSettings({ limitGB: 0.1, days: 0 });
    expect(await paths()).toEqual(["Video/b.mp4"]);
    // Alone over the limit, a video still stays, or it could never be played.
    await keep("c.mp4", 120 * 1024 * 1024);
    expect(await paths()).toEqual(["Video/c.mp4"]);
  });

  it("go when their video is deleted", async () => {
    await keep("gone.mp4", 10);
    await keep("a.mp4", 10);
    await sweepCopies();
    expect(await paths()).toEqual(["Video/a.mp4"]);
  });

  it("with more frames serve a rate that only follows the screen", async () => {
    await keep("a.mp4", 10, 0, { fps: 165 });
    const [copy] = await listCopies();
    expect(await findCopy(copy!.base, 144, false)).toBeNull();
    expect((await findCopy(copy!.base, 144, true))?.fps).toBe(165);
    expect(await findCopy(copy!.base, 240, true)).toBeNull();
  });

  it("are downloaded under a plain name", () => {
    expect(downloadName("Video/123_1.mp4", "RIFE 4.26, 120 fps")).toBe("123_1_RIFE-4.26-120-fps.mp4");
    expect(downloadName('a "b".mov', "EMA-VFI small, 59.94 fps")).toBe("a-b-_EMA-VFI-small-59.94-fps.mp4");
  });
});
