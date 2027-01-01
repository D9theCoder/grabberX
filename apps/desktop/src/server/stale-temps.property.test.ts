import { readdir, rm, utimes } from "node:fs/promises";
import { join } from "node:path";
import { expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();
const HOUR = 3_600_000;
const name = fc.oneof(
  fc.tuple(fc.constantFrom("drive-index.json", "settings.json", "a.b"), fc.nat(99_999), fc.stringMatching(/^[0-9a-f]{12}$/)).map(([file, pid, hex]) => `${file}.${pid}.${hex}.tmp`),
  fc.constantFrom("settings.json", "settings.json.bak", "notes.tmp", "mobile-ca.json", ".1.0123456789ab.tmp", "x.1.0123456789ab.tmp.json", "x.0123456789ab.tmp", "drive-key.json"),
);

holds(
  "only half-written files of grabberX's own that nothing can still be writing are deleted",
  [fc.uniqueArray(fc.record({ name, folder: fc.constantFrom("", "runs", "thumbs"), hours: fc.constantFrom(0, 0.5, 2, 100) }), { selector: (each) => `${each.folder}/${each.name}`, maxLength: 12 })],
  async (files) => {
    const { removeStaleTemps } = await import("@/server/stale-temps");
    await rm(box.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    const now = Date.now();
    for (const each of files) {
      const path = await put(box.home, join(each.folder, each.name));
      const at = new Date(now - each.hours * HOUR);
      await utimes(path, at, at);
    }
    const goes = (each: (typeof files)[number]) => /^[^.].*\.\d+\.[0-9a-f]{12}\.tmp$/.test(each.name) && each.hours > 1 && each.folder !== "thumbs";
    expect(await removeStaleTemps(now)).toBe(files.filter(goes).length);
    const left = (await readdir(box.home, { recursive: true, withFileTypes: true }).catch(() => [])).filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
    expect(left.sort()).toEqual(files.filter((each) => !goes(each)).map((each) => join(box.home, each.folder, each.name)).sort());
  },
  { runs: 40 },
);
