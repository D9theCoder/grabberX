import { mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DriveFileEntry } from "@grabberx/shared/lib/drive";
import { hideDriveFile, listHiddenDriveFiles, recordDriveUploadedFile } from "@/server/drive/catalog";
import { getDriveSettings, resetDriveSettingsCache, saveDriveSettings } from "@/server/drive/settings";
import { makeSandbox } from "@/test/kit";
import type { Sandbox } from "@/test/kit";

let box: Sandbox;
let aliases = 0;

beforeEach(async () => {
  box = await makeSandbox();
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(async () => {
  vi.restoreAllMocks();
  await box.remove();
});

/** The same state folder under another name, which the Drive modules treat as a fresh start, as after a restart. */
async function restart(): Promise<void> {
  const alias = join(box.root, `restart-${(aliases += 1)}`);
  await symlink(box.home, alias, "junction");
  process.env.GATHER_HOME = alias;
  resetDriveSettingsCache();
}

const entry = (path: string): DriveFileEntry => ({
  fileId: `id-${path}`,
  account: "alice",
  path,
  name: path.split("/").pop()!,
  size: 1,
  mtimeMs: 1,
  kind: "image",
  syncedAt: 1,
});

describe("Drive catalog file", () => {
  it("keeps the hidden files when drive-index.json is found damaged", async () => {
    await recordDriveUploadedFile(entry("Image/1.jpg"));
    await hideDriveFile("alice", "Image/1.jpg");
    await writeFile(join(box.home, "drive-index.json"), Buffer.alloc(256));

    await restart();
    expect(await listHiddenDriveFiles()).toEqual(["alice/Image/1.jpg"]);
    expect((await readdir(box.home)).some((name) => name.startsWith("drive-index.json.damaged-"))).toBe(true);
  });

  it("writes nothing over a catalog that can't be opened, and reads it again once it can", async () => {
    await hideDriveFile("alice", "Image/2.jpg");
    await restart();
    // A folder in its place can't be read as a file: the stand-in for a file locked by another program.
    const file = join(box.home, "drive-index.json");
    await rm(file);
    await mkdir(file);
    await expect(hideDriveFile("alice", "Image/3.jpg")).rejects.toThrow("couldn't be opened");

    await rm(file, { recursive: true });
    await writeFile(file, JSON.stringify({ version: 1, accounts: {}, hidden: { alice: ["Image/2.jpg"] } }));
    expect(await listHiddenDriveFiles()).toEqual(["alice/Image/2.jpg"]);
  });
});

describe("Drive settings file", () => {
  it("puts the last saved settings back when drive.json is found damaged", async () => {
    await saveDriveSettings({ accounts: ["alice", "bob"], keepOnPc: ["bob"] });
    await writeFile(join(box.home, "drive.json"), "{");

    await restart();
    const settings = await getDriveSettings();
    expect(settings.accounts).toEqual(["alice", "bob"]);
    expect(settings.keepOnPc).toEqual(["bob"]);
  });

  it("refuses to save over settings that can't be opened right now", async () => {
    await saveDriveSettings({ accounts: ["alice"] });
    await restart();
    const file = join(box.home, "drive.json");
    await rm(file);
    await mkdir(file);
    expect((await getDriveSettings()).accounts).toEqual([]);
    await expect(saveDriveSettings({ paused: true })).rejects.toThrow("couldn't be read just now");
  });
});
