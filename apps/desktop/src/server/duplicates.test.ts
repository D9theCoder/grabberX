import { readFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { makeSandbox, put } from "@/test/kit";

let media = "";
let home = "";
beforeEach(async () => {
  const box = await makeSandbox();
  media = box.media;
  home = box.home;
  return box.remove;
});

/** A picture of 9×8 blocks of grey, laid out by `seed`, so its dHash has bits both ways. */
function blocks(width: number, height: number, seed = 1) {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const column = Math.floor((x / width) * 9);
      const row = Math.floor((y / height) * 8);
      const value = ((column * 7 + row * 3) * seed * 29) % 256;
      data.fill(value, (y * width + x) * 3, (y * width + x) * 3 + 3);
    }
  }
  return sharp(data, { raw: { width, height, channels: 3 } });
}

async function until(check: () => boolean) {
  await vi.waitFor(() => expect(check()).toBe(true), { timeout: 20_000, interval: 50 });
}

describe("the duplicate scan", () => {
  it("finds an exact copy in another account and the same photo at another size, and keeps fingerprints", async () => {
    const big = await blocks(450, 320).png().toBuffer();
    const small = await blocks(225, 160).jpeg({ quality: 70 }).toBuffer();
    const other = await blocks(450, 320, 5).png().toBuffer();
    await put(media, "alice/archive.sqlite3", "");
    await put(media, "bob/archive.sqlite3", "");
    await put(media, "alice/Image/1_1.png", big);
    await put(media, "bob/Image/2_1.png", big);
    await put(media, "bob/Image/3_1.jpg", small);
    await put(media, "bob/Image/4_1.png", other);
    vi.resetModules();
    const { duplicateScan, forgetDuplicates, startDuplicateScan } = await import("@/server/duplicates");

    startDuplicateScan();
    await until(() => duplicateScan().state === "done");
    const scan = duplicateScan();
    if (scan.state !== "done") throw new Error("not done");
    expect(scan.files).toBe(4);
    expect(scan.groups).toHaveLength(1);
    const ids = scan.groups[0]!.files.map((file) => file.id).sort();
    expect(ids).toEqual(["alice/Image/1_1.png", "bob/Image/2_1.png", "bob/Image/3_1.jpg"]);
    // Two the same bytes and one smaller copy: a lookalike group, the full-size picture first.
    expect(scan.groups[0]!.match).toBe("similar");
    expect(scan.groups[0]!.files[2]!.id).toBe("bob/Image/3_1.jpg");

    const saved = JSON.parse(await readFile(join(home, "fingerprints.json"), "utf8"));
    expect(Object.keys(saved).sort()).toEqual(["alice/Image/1_1.png", "bob/Image/2_1.png", "bob/Image/3_1.jpg", "bob/Image/4_1.png"]);
    expect(saved["alice/Image/1_1.png"].sha1).toBe(saved["bob/Image/2_1.png"].sha1);

    forgetDuplicates(new Set(["bob/Image/2_1.png", "bob/Image/3_1.jpg"]));
    const after = duplicateScan();
    expect(after.state === "done" && after.groups).toEqual([]);
  });
});
