import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { makeSandbox } from "@/test/kit";
import type { Sandbox } from "@/test/kit";
import { getSettings, saveSettings } from "@/server/store";
import { invalidateMediaIndex, knownMeta } from "@/server/media-index";
import { invalidateMediaPathCache, resolveMediaPath } from "@/server/media";

let box: Sandbox;

beforeEach(async () => {
  box = await makeSandbox();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await box.remove();
});

describe("concurrent cache reads and invalidations", () => {
  holds(
    "concurrent settings reads overlapping a save never poison the cache with older values",
    [fc.array(fc.integer({ min: 1, max: 3 }), { minLength: 2, maxLength: 6 })],
    async (sequence) => {
      await saveSettings({ mediaRoot: box.media, concurrency: sequence[0]! });
      for (const next of sequence.slice(1)) {
        // Kick off concurrent readers while writing the next concurrency value.
        const readers = [getSettings(), getSettings(), getSettings()];
        await saveSettings({ concurrency: next });
        await Promise.all(readers);
        const after = await getSettings();
        expect(after.concurrency).toBe(next);
      }
    },
    { runs: 15 },
  );

  holds(
    "invalidating media path and media index caches while reads are in flight never hides freshly written files",
    [fc.array(fc.stringMatching(/^[a-z][a-z0-9]{2,8}$/), { minLength: 1, maxLength: 4 })],
    async (names) => {
      const account = "alice";
      const dir = join(box.media, account);
      await mkdir(dir, { recursive: true });
      await saveSettings({ mediaRoot: box.media });

      for (const name of names) {
        const filename = `${name}.jpg`;
        const full = join(dir, filename);
        await writeFile(full, Buffer.from([0xff, 0xd8, 0xff, 0xd9]));

        const inFlight = [
          resolveMediaPath(box.media, account, filename).catch(() => null),
          knownMeta(dir, [{ name: filename, kind: "image", size: 4, mtimeMs: Date.now() }]).catch(() => null),
        ];
        invalidateMediaPathCache();
        invalidateMediaIndex(dir);
        await Promise.all(inFlight);

        const resolved = await resolveMediaPath(box.media, account, filename);
        expect(resolved.full.toLowerCase()).toBe(full.toLowerCase());
      }
    },
    { runs: 10 },
  );
});
