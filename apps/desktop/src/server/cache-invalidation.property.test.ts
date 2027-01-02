import { mkdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { deferred, makeSandbox, put } from "@/test/kit";
import type { Sandbox } from "@/test/kit";
import { peekAccountMarks, setFavorites } from "@/server/gallery-state";
import { forgetAccountStats, listAccounts } from "@/server/library";
import { getSettings, saveSettings } from "@/server/store";
import { invalidateMediaIndex, knownMeta } from "@/server/media-index";
import { invalidateMediaPathCache, resolveMediaPath } from "@/server/media";

/** Holds the next read of one path once it has its answer, which is how a change gets in between the two. */
const held = vi.hoisted(() => ({ path: "", reached: () => {}, go: Promise.resolve() as Promise<void> }));
const afterHold = vi.hoisted(() => async (path: unknown) => {
  if (held.path === "" || String(path).toLowerCase() !== held.path.toLowerCase()) return;
  held.path = "";
  const { go } = held;
  held.reached();
  await go;
});
vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  const slow = <T extends (...args: never[]) => Promise<unknown>>(read: T) =>
    (async (...args: Parameters<T>) => {
      const answer = await read(...args);
      await afterHold(args[0]);
      return answer;
    }) as unknown as T;
  const mocked = { ...actual, readFile: slow(actual.readFile as never) as typeof actual.readFile, readdir: slow(actual.readdir as never) as typeof actual.readdir };
  return { ...mocked, default: mocked };
});

/** Starts `read`, and returns once it has read `path` and waits. `finish` lets it go on. */
async function holdAt<T>(path: string, read: () => Promise<T>): Promise<{ finish: () => Promise<T> }> {
  const [reached, go] = [deferred(), deferred()];
  Object.assign(held, { path, reached: reached.resolve, go: go.promise });
  const reading = read();
  await reached.promise;
  return {
    finish: () => {
      go.resolve();
      return reading;
    },
  };
}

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

  const post = fc.constantFrom("1", "2", "3");
  type Marks = { cached: { state: { accounts: Map<string, { favorites: Set<string> }> } } | null; reading: Promise<unknown> | null };
  const marks = () => (globalThis as unknown as Record<symbol, Marks>)[Symbol.for("gather.gallery-state")]!;

  holds(
    "favorites saved while the file is being read are what is kept in memory, and a newer read is not forgotten for an older one",
    [fc.uniqueArray(post, { minLength: 2, maxLength: 2 })],
    async ([first, second]) => {
      const file = join(box.home, "gallery.json");
      await setFavorites("alice", ["1", "2", "3"], false);
      await setFavorites("alice", [first!], true);
      // Old enough to be kept, and another file than the one written just now.
      await utimes(file, 1_700_000_000, 1_700_000_000);
      const old = await holdAt(file, () => peekAccountMarks("alice"));
      await setFavorites("alice", [second!], true);
      await utimes(file, 1_700_000_100, 1_700_000_100);
      const newer = await holdAt(file, () => peekAccountMarks("alice"));
      const { reading } = marks();
      await old.finish();
      expect(marks().reading).toBe(reading);
      expect(reading).not.toBeNull();
      expect(marks().cached).toBeNull();
      const wanted = [first, second].sort();
      expect([...(await newer.finish()).favorites].sort()).toEqual(wanted);
      expect([...marks().cached!.state.accounts.get("alice")!.favorites].sort()).toEqual(wanted);
      expect([...(await peekAccountMarks("alice")).favorites].sort()).toEqual(wanted);
    },
    { runs: 6 },
  );

  let libraries = 0;
  holds(
    "an account or a year made while the library is being listed shows in the next list, though the folder's time says nothing changed",
    [fc.constantFrom("account", "year")],
    async (what) => {
      const media = join(box.media, `library-${++libraries}`);
      await put(media, "alice/archive.sqlite3", "");
      await put(media, "alice/Image/1.jpg");
      await saveSettings({ mediaRoot: media });
      const before = new Date(1_700_000_000_000);
      const watched = what === "account" ? media : join(media, "alice", "Image");
      const still = async () => {
        for (const path of [join(media, "alice", "Image"), join(media, "alice"), media]) await utimes(path, before, before);
      };
      await still();
      forgetAccountStats();
      const listing = await holdAt(watched, listAccounts);
      if (what === "account") await put(media, "ben/archive.sqlite3", "");
      else await mkdir(join(watched, "2025"));
      await still();
      forgetAccountStats();
      await listing.finish();
      const found = await listAccounts();
      expect(found.map(({ folder }) => folder)).toEqual(what === "account" ? ["alice", "ben"] : ["alice"]);
      expect(found[0]!.layout).toBe(what === "year" ? "byTypeYear" : "byType");
    },
    { runs: 6 },
  );
});
