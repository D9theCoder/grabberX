import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { getDerivativeCache } from "@/server/offline/cache";
import { getCopiesLimitMB, retireAutomaticCopies, saveCopiesLimitMB } from "@/server/offline/settings";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();
const KEY = "a".repeat(40);

describe("the settings of the automatic offline copies", () => {
  it("are left behind once: the copies go, the limit and everything else in their folder stay", async () => {
    const chosen = join(box.root, "chosen");
    await put(chosen, `${KEY}.avif`, "copy");
    await put(chosen, `${"b".repeat(40)}.10.mp4.pass`, "");
    await put(chosen, "holiday.jpg", "theirs");
    await put(box.home, `offline-files/${KEY}.mp4`, "copy");
    await put(box.home, "offline.json", JSON.stringify({ version: 3, enabled: true, quality: "compact", pcCacheMB: 2048, cacheDir: chosen }));

    await retireAutomaticCopies();
    expect(await readdir(chosen)).toEqual(["holiday.jpg"]);
    expect(await readdir(join(box.home, "offline-files"))).toEqual([]);
    expect(JSON.parse(await readFile(join(box.home, "offline.json"), "utf8"))).toEqual({ version: 4, pcCacheMB: 2048 });

    // What is made after that is a phone's own request, which no later start may take away.
    await getDerivativeCache().writeBytes(KEY, "avif", Buffer.from("asked for"));
    await retireAutomaticCopies();
    expect(getDerivativeCache().get(KEY)).toBeDefined();
    await saveCopiesLimitMB(4096);
    expect(await getCopiesLimitMB()).toBe(4096);
    expect(getDerivativeCache().get(KEY)).toBeDefined();
  });
});
