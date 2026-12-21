import { stat } from "node:fs/promises";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { askedToKeep, CopyMaker } from "@/server/offline/copy-maker";
import { prepareImage } from "@/server/offline/images";
import { saveSettings } from "@/server/store";
import { fileSandbox, put } from "@/test/kit";

vi.mock("@/server/offline/images", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/server/offline/images")>()),
  prepareImage: vi.fn(async (path: string) => {
    if (path.endsWith("100_1.jpg")) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    return { kind: "file" as const, ext: "avif", bytes: Buffer.from("small") };
  }),
}));

const box = fileSandbox();

async function fileOf(filename: string) {
  const { size, mtimeMs } = await stat(join(box.media, "acct", "Image", filename));
  return { id: `acct/Image/${filename}`, account: "acct", folder: "Image", filename, kind: "image" as const, size, mtime: Math.floor(mtimeMs), v: "1" };
}

beforeAll(async () => {
  for (const name of ["100_1.jpg", "101_1.jpg"]) await put(box.media, `acct/Image/${name}`, "not really a picture");
  await saveSettings({ mediaRoot: box.media });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("CopyMaker", () => {
  it("makes a copy when asked, once for everyone who asks meanwhile", async () => {
    const maker = new CopyMaker();
    const file = await fileOf("101_1.jpg");
    const answers = await Promise.all([maker.request(file, "compact", 5000), maker.request(file, "compact", 5000)]);
    expect(answers).toMatchObject([{ kind: "file", size: 5 }, { kind: "file", size: 5 }]);
    expect(prepareImage).toHaveBeenCalledTimes(1);
  });

  it("leaves a file alone for a while after a system error, and says for how long", async () => {
    const maker = new CopyMaker();
    const file = await fileOf("100_1.jpg");
    vi.mocked(prepareImage).mockClear();
    expect(await maker.request(file, "balanced", 5000)).toBe("preparing");
    expect(await maker.request(file, "balanced", 5000)).toBe("preparing");
    expect(prepareImage).toHaveBeenCalledTimes(1);
    expect(maker.retryDelay(file, "balanced")).toBeGreaterThan(60_000);
    expect(maker.retryDelay(await fileOf("101_1.jpg"), "balanced")).toBe(0);
  });

  it("makes nothing once it was stopped", async () => {
    const maker = new CopyMaker();
    await maker.stop();
    expect(await maker.request(await fileOf("101_1.jpg"), "high", 5000)).toBe("preparing");
  });
});

describe("askedToKeep", () => {
  const sizes: Record<string, number> = { new1: 20, new2: 20, old1: 5 };
  const bytesOf = (key: string) => sizes[key] ?? 0;
  const asked = new Map([["old1", 1], ["new2", 2], ["new1", 3], ["waiting", 4]]);

  it("keeps the newest that fit, and always the newest one", () => {
    expect(askedToKeep(asked, bytesOf, 100)).toEqual(["new1", "new2", "old1"]);
    expect(askedToKeep(asked, bytesOf, 30)).toEqual(["new1", "old1"]);
    expect(askedToKeep(asked, bytesOf, 10)).toEqual(["new1"]);
  });
});
