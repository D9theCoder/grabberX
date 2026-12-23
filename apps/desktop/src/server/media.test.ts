import { mkdir, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { etagOf, listFolder, MediaPathError, parseRelativePath, resolveMediaPath, statMediaFile } from "@/server/media";
import { saveSettings } from "@/server/store";
import { put, fileSandbox } from "@/test/kit";

const box = fileSandbox();

beforeAll(async () => {
  const files = {
    "username/Image/2025/100_1.jpg": "abcdefghij",
    "username/Image/200_1.png": "png",
    "username/Image/200_1.json": "{}",
    "username/Image/300_1.jpg.part": "x",
    "username/Video/400_1.mp4": "video",
    "username/archive.sqlite3": "db",
    "example_user/Image/500_1.jpg": "secret",
  };
  for (const [path, data] of Object.entries(files)) await put(box.media, path, data);
  await mkdir(join(box.media, "src"));
  await put(box.root, "outside.jpg", "outside");
  await saveSettings({ mediaRoot: box.media });
});

async function rejects(promise: Promise<unknown>, status: number) {
  await expect(promise).rejects.toBeInstanceOf(MediaPathError);
  await expect(promise).rejects.toMatchObject({ status });
}

describe("parseRelativePath", () => {
  it.each(["..", "../example_user/Image/500_1.jpg", "Image/../../outside.jpg", "Image/./100_1.jpg", "/etc/passwd",
    "C:/Windows/win.ini", "C:\\Windows\\win.ini", "Image\\100_1.jpg", "Image//100_1.jpg", "Image/", ".gather/settings.json",
    "Image/con.jpg", "Image/file:stream.jpg", "Image/a*.jpg", "Image/100_1.jpg.", "\\\\server\\share\\x.jpg",
    "Image/100%20_1.jpg"])("rejects %s", (raw) => {
    expect(() => parseRelativePath(raw)).toThrow(MediaPathError);
  });
});

describe("resolveMediaPath", () => {
  it("resolves a file inside the account, and none that is missing, reserved or another account's", async () => {
    const result = await resolveMediaPath(box.media, "username", "Image/2025/100_1.jpg");
    expect(result.full).toBe(resolve(box.media, "username", "Image", "2025", "100_1.jpg"));

    for (const [account, path] of [["src", ""], [".gather", ""], ["..", "x.jpg"], ["user/name", ""], ["C:", ""], ["", ""]]) {
      await rejects(resolveMediaPath(box.media, account!, path!), 400);
    }

    const other = resolve(box.media, "example_user", "Image", "500_1.jpg");
    for (const path of ["../example_user/Image/500_1.jpg", "..%2Fexample_user", other]) {
      await rejects(resolveMediaPath(box.media, "username", path), 400);
    }

    await rejects(resolveMediaPath(box.media, "username", "Image/999_1.jpg"), 404);
    await rejects(resolveMediaPath(box.media, "nobody", ""), 404);
  });

  it("refuses a symlink that leaves the account folder", async (context) => {
    const link = join(box.media, "username", "Image", "link.jpg");
    await symlink(join(box.root, "outside.jpg"), link, "file").catch(() => context.skip());
    await rejects(resolveMediaPath(box.media, "username", "Image/link.jpg"), 400);
  });
});

describe("statMediaFile", () => {
  it("gives a file's size and a tag that changes with it", async () => {
    const file = await statMediaFile("username", "Image/2025/100_1.jpg");
    expect([file.name, file.info.size]).toEqual(["100_1.jpg", 10]);

    const base = etagOf({ size: 10, mtimeMs: 1000 });
    expect(etagOf({ size: 11, mtimeMs: 1000 })).not.toBe(base);
    expect(etagOf({ size: 10, mtimeMs: 2000 })).not.toBe(base);
  });

  it.each(["archive.sqlite3", "Image/200_1.json", "Image/300_1.jpg.part", "Image"])(
    "serves only known media files, not %s",
    async (path) => {
      await rejects(statMediaFile("username", path), 400);
    },
  );
});

describe("listFolder", () => {
  it("lists sub-folders first and only media files, and rejects traversal and missing folders", async () => {
    const images = await listFolder("username", "Image");
    expect(images.folders).toEqual([{ name: "2025" }]);
    expect(images.files).toEqual([expect.objectContaining({ name: "200_1.png", kind: "image", size: 3 })]);
    const account = await listFolder("username", "");
    expect(account.folders.map((folder) => folder.name).sort()).toEqual(["Image", "Video"]);
    expect(account.files).toEqual([]);
    expect((await listFolder("username", "Video")).files).toMatchObject([{ name: "400_1.mp4", kind: "video" }]);

    await rejects(listFolder("username", "../example_user"), 400);
    await rejects(listFolder("username", "Nope"), 404);
    await rejects(listFolder("username", "Image/200_1.png"), 404);
  });
});
