import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";

const { isOlderGalleryDl, seedGalleryDl } = createRequire(import.meta.url)("../../../../electron/lib.cjs");

// In the order they came out.
const VERSIONS = ["1.32.9", "1.32.19", "1.32.23", "1.33.0-dev:2026.11.12", "1.33.0-dev:2026.12.26", "1.33.0", "1.33.1-dev:2027.01.02", "2.0.0"];
const version = fc.nat(VERSIONS.length - 1);
const start = fc.record({ release: fc.nat(2), bundled: version, userUpdatesTo: fc.option(version, { nil: undefined }), silent: fc.boolean() });

describe("the PC's own gallery-dl", () => {
  holds("comes before another by its number and then its day, and never by one that can't be read", [version, version], (a, b) => {
    expect(isOlderGalleryDl(VERSIONS[a], VERSIONS[b])).toBe(a < b);
    expect([isOlderGalleryDl(null, VERSIONS[b]), isOlderGalleryDl(VERSIONS[a], "unknown")]).toEqual([false, false]);
  });

  // A "program" here is a file that holds its own version.
  holds("never gets older by itself, is as new as the one in the app after an update of grabberX, and stays the user's own until the next", [fc.option(version, { nil: undefined }), fc.array(start, { minLength: 1, maxLength: 6 })], async (first, starts) => {
    const folder = mkdtempSync(join(tmpdir(), "gather-seed-"));
    const [seed, own] = [join(folder, "bundled.exe"), join(folder, "bin", "gallery-dl.exe")];
    try {
      let mine = first;
      if (mine !== undefined) {
        writeFileSync(seed, `${mine}`);
        await seedGalleryDl(seed, own, "older", async (exe: string) => VERSIONS[Number(readFileSync(exe, "utf8"))]);
      }
      let compared: number | undefined;
      for (const { release, bundled, userUpdatesTo, silent } of starts) {
        writeFileSync(seed, `${bundled}`);
        await seedGalleryDl(seed, own, `1.2.${release}`, async (exe: string) => (silent ? null : VERSIONS[Number(readFileSync(exe, "utf8"))]));
        const now = Number(readFileSync(own, "utf8"));
        if (mine === undefined) expect(now).toBe(bundled);
        else expect(now).toBe(silent || compared === release ? mine : Math.max(mine, bundled));
        if (mine === undefined || !silent) compared = release;
        mine = now;
        if (userUpdatesTo !== undefined) writeFileSync(own, `${(mine = userUpdatesTo)}`);
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }, { runs: 150 });
});
