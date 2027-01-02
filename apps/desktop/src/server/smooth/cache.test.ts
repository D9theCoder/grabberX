import { rename, writeFile } from "node:fs/promises";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { downloadName } from "@grabberx/shared/lib/smooth-cache";
import { interpolationSettingsSchema } from "@grabberx/shared/lib/interpolation";
import { moveAccountFolder } from "@/server/library";
import { baseOf, keptBaseOf } from "@/server/smooth/request";
import { clearCopies, copyKey, findCopy, getCacheSettings, listCopies, partPath, publishCopy, saveCacheSettings, sweepCopies } from "@/server/smooth/cache";
import { saveSettings } from "@/server/store";
import { put, fileSandbox } from "@/test/kit";

const box = fileSandbox();
const DAY = 86_400_000;
const MB = 1024 * 1024;

beforeAll(async () => {
  for (const name of ["a.mp4", "b.mp4", "c.mp4"]) await put(box.media, `someone/Video/${name}`, "video");
  await saveSettings({ mediaRoot: box.media });
});

beforeEach(async () => {
  await saveCacheSettings({ limitGB: 1000, days: 0 });
  await clearCopies();
});

/** Saves a copy of `name` of `bytes` bytes, last watched `ago` milliseconds back. */
async function keep(name: string, bytes = 10, ago = 0, fps = 60): Promise<void> {
  const key = copyKey(name.charCodeAt(0).toString(16).padStart(40, "0"), fps);
  const part = await partPath(key);
  await writeFile(part, Buffer.alloc(bytes));
  const at = Date.now() - ago;
  const meta = { account: "someone", path: `Video/${name}`, version: "1", madeWith: "RIFE 4.26, 60 fps" };
  await publishCopy(part, key, { ...meta, createdAt: at, watchedAt: at, base: key.slice(0, 40), fps });
}

const paths = async () => (await listCopies()).map((copy) => copy.path).sort();

it("saving one cache setting leaves the others as they are", async () => {
  await saveCacheSettings({ limitGB: 2.5 });
  await saveCacheSettings({ days: 3 });
  expect(await getCacheSettings()).toMatchObject({ limitGB: 2.5, days: 3 });
});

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
    await keep("a.mp4", 70 * MB, 2 * DAY);
    await keep("b.mp4", 70 * MB, DAY);
    // 0.1 GB, the smallest limit there is, holds one of the two.
    await saveCacheSettings({ limitGB: 0.1, days: 0 });
    expect(await paths()).toEqual(["Video/b.mp4"]);
    // Alone over the limit, a video still stays, or it could never be played.
    await keep("c.mp4", 120 * MB);
    expect(await paths()).toEqual(["Video/c.mp4"]);
  });

  it("keep the one watched last of those whose video is still here, also when it alone is over the limit", async () => {
    await saveCacheSettings({ limitGB: 0.1, days: 0 });
    await keep("a.mp4", 120 * MB, DAY);
    await keep("gone.mp4");
    expect(await paths()).toEqual(["Video/a.mp4"]);
  });

  it("go along with a renamed account, however often, and are still the ones found for its videos", async () => {
    await put(box.media, "someone/archive.sqlite3", "");
    const settings = interpolationSettingsSchema.parse({ engine: "rife4" });
    const plan = { source: { num: 30, den: 1 }, output: { num: 60, den: 1 }, width: 640, height: 360 };
    const base = baseOf("someone", "Video/a.mp4", "1", plan, settings);
    const part = await partPath("first");
    await writeFile(part, "copy");
    await publishCopy(part, copyKey(base, 60), { account: "someone", path: "Video/a.mp4", version: "1", base, fps: 60, madeWith: "RIFE", createdAt: 1, watchedAt: Date.now() });
    try {
      for (const [from, to] of [["someone", "other"], ["other", "Other"], ["Other", "third"]] as const) {
        await moveAccountFolder(from, to);
        await sweepCopies();
        expect((await listCopies()).map(({ account, key }) => [account, key])).toEqual([[to, copyKey(base, 60)]]);
        expect(await keptBaseOf(to, "Video/a.mp4", "1", plan, settings)).toEqual({ base, madeAs: "someone" });
      }
      // Another way of making it is another copy, under the name it has now.
      const others = interpolationSettingsSchema.parse({ engine: "rife4", rifeDetail: 1 });
      if (baseOf("third", "Video/a.mp4", "1", plan, others) !== baseOf("third", "Video/a.mp4", "1", plan, settings)) {
        expect(await keptBaseOf("third", "Video/a.mp4", "1", plan, others)).toEqual({ base: baseOf("third", "Video/a.mp4", "1", plan, others) });
      }
    } finally {
      await moveAccountFolder("third", "someone");
    }
  });

  it("go when their video is deleted", async () => {
    await keep("gone.mp4");
    await keep("a.mp4");
    await sweepCopies();
    expect(await paths()).toEqual(["Video/a.mp4"]);
  });

  it("all stay while the library's drive is away", async () => {
    await keep("a.mp4");
    await keep("b.mp4");
    await rename(box.media, `${box.media}-unplugged`);
    await sweepCopies();
    await rename(`${box.media}-unplugged`, box.media);
    expect(await paths()).toEqual(["Video/a.mp4", "Video/b.mp4"]);
  });

  it("serve a rate that only follows the screen, and are downloaded under a plain name", async () => {
    await keep("a.mp4", 10, 0, 165);
    const [copy] = await listCopies();
    expect(await findCopy(copy!.base, 144, false)).toBeNull();
    expect((await findCopy(copy!.base, 144, true))?.fps).toBe(165);
    expect(await findCopy(copy!.base, 240, true)).toBeNull();

    expect(downloadName("Video/123_1.mp4", "RIFE 4.26, 120 fps")).toBe("123_1_RIFE-4.26-120-fps.mp4");
    expect(downloadName('a "b".mov', "EMA-VFI small, 59.94 fps")).toBe("a-b-_EMA-VFI-small-59.94-fps.mp4");
  });
});
