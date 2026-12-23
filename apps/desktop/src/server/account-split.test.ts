import { access, readdir } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DEFAULT_ADVANCED } from "@grabberx/shared/lib/spec";
import type { JobSpec, Run, SiteId } from "@grabberx/shared/lib/spec";
import { buildUpdateSpec, enrichLibraryEntry } from "@/lib/update-spec";
import { planAccountSplit, splitAccountFolder } from "@/server/account-split";
import { readAllArchiveEntries, readArchiveEvidence, writeArchiveFile } from "@/server/archive";
import { listDriveAccountFiles, replaceDriveAccountFiles } from "@/server/drive/catalog";
import { detectFolderSites } from "@/server/folder-site";
import { accountSite, changeAlbumPosts, createAlbum, getAccountMarks, getAlbum, saveResume, setFavorites } from "@/server/gallery-state";
import { getAccountHint, listAccounts } from "@/server/library";
import { prepareNewRunSpec } from "@/server/run-request";
import { getSettings, listRuns, saveRun } from "@/server/store";
import { fileSandbox, put } from "@/test/kit";

const box = fileSandbox();

const exists = (path: string) => access(path).then(() => true, () => false);

function makeSpec(site: SiteId, account: string, over: Partial<JobSpec> = {}): JobSpec {
  return {
    site,
    account,
    media: "all",
    layout: { kind: "byType" },
    advanced: { ...DEFAULT_ADVANCED },
    simulate: false,
    ...over,
  };
}

function makeRun(id: string, site: SiteId, account: string, startedAt: string, folder?: string): Run {
  return {
    id,
    spec: makeSpec(site, account, folder ? { folder } : {}),
    steps: [],
    stepIndex: 0,
    status: "done",
    startedAt,
    endedAt: startedAt,
    exitCode: 0,
    counts: { saved: 2, skipped: 0, failed: 0 },
  };
}

describe("multi-site folder collision prevention", () => {
  it("keeps short folder name for the first site and auto-disambiguates a second site", async () => {
    await put(box.media, "alice/Image/1800000000000000001_1.jpg", "x-photo");
    await writeArchiveFile(join(box.media, "alice/archive.sqlite3"), ["twitter1800000000000000001_1"]);
    await saveRun(makeRun("r1", "x", "alice", "2026-01-01T10:00:00.000Z"));

    // Downloading X @alice reuses alice/.
    const xHint = await getAccountHint({ site: "x", account: "alice" });
    expect(xHint.kind).toBe("exists");
    if (xHint.kind === "exists") {
      expect(xHint.folder).toBe("alice");
      expect(xHint.collidedWith).toBeUndefined();
    }

    // Downloading Instagram @alice auto-routes to alice_instagram/.
    const igHint = await getAccountHint({ site: "instagram", account: "alice" });
    expect(igHint.kind).toBe("new");
    if (igHint.kind === "new") {
      expect(igHint.folder).toBe("alice_instagram");
      expect(igHint.collidedWith).toEqual({ folder: "alice", site: "x" });
    }

    const prepared = await prepareNewRunSpec(makeSpec("instagram", "alice"));
    expect(prepared.ok).toBe(true);
    if (prepared.ok) expect(prepared.spec.folder).toBe("alice_instagram");

    // Once alice_instagram exists for Instagram, subsequent downloads reuse it cleanly.
    await put(box.media, "alice_instagram/Image/3400000000000000001.jpg", "ig-photo");
    await writeArchiveFile(join(box.media, "alice_instagram/archive.sqlite3"), ["instagram3400000000000000001"]);
    await saveRun(makeRun("r2", "instagram", "alice", "2026-01-02T10:00:00.000Z", "alice_instagram"));

    const igSecondHint = await getAccountHint({ site: "instagram", account: "alice" });
    expect(igSecondHint.kind).toBe("exists");
    if (igSecondHint.kind === "exists") {
      expect(igSecondHint.folder).toBe("alice_instagram");
      expect(igSecondHint.collidedWith).toEqual({ folder: "alice", site: "x" });
    }

    // Explicitly forcing folder="alice" for Instagram is refused.
    const forcedHint = await getAccountHint({ site: "instagram", account: "alice", folder: "alice" });
    expect(forcedHint.kind).toBe("invalid");
    const forcedRun = await prepareNewRunSpec(makeSpec("instagram", "alice", { folder: "alice" }));
    expect(forcedRun.ok).toBe(false);
  });
});

describe("mixed-site folder detection and splitting", () => {
  it("detects mixed folders from runs and archive, even after runs are cleared", async () => {
    await put(box.media, "bob/Image/1800000000000000001_1.jpg", "x1");
    await put(box.media, "bob/Image/3400000000000000001.jpg", "ig1");
    await writeArchiveFile(join(box.media, "bob/archive.sqlite3"), [
      "twitter1800000000000000001_1",
      "instagram3400000000000000001",
    ]);

    expect((await readArchiveEvidence(box.media, "bob")).sites).toEqual(["x", "instagram"]);
    const info = await detectFolderSites(box.media, "bob", []);
    expect(info.mixed).toBe(true);
    expect(info.sites).toEqual(["x", "instagram"]);
  });

  it("splits media, sidecars, archive, runs, gallery state, and hides moved Drive entries cleanly", async () => {
    // Set up an already-mixed folder `carol` that downloaded X first and Instagram second.
    await put(box.media, "carol/Image/1800000000000000001_1.jpg", "x-photo");
    await put(box.media, "carol/Image/1800000000000000001_1.jpg.json", JSON.stringify({ category: "twitter" }));
    await put(box.media, "carol/Image/2025/3400000000000000001.jpg", "ig-photo");
    await put(box.media, "carol/Image/2025/3400000000000000001.jpg.json", JSON.stringify({ category: "instagram" }));
    await put(box.media, "carol/Video/3400000000000000002_3400000000000000003.mp4", "ig-video");
    await put(box.media, "carol/Image/mystery_note.jpg", "unclassified");

    await writeArchiveFile(join(box.media, "carol/archive.sqlite3"), [
      "twitter1800000000000000001_1",
      "instagram3400000000000000001",
      "instagram3400000000000000002_3400000000000000003",
    ]);

    // X ran first (older), Instagram ran second (newer -> broke Update before the fix!).
    await saveRun(makeRun("r_x", "x", "carol", "2026-01-01T10:00:00.000Z"));
    await saveRun(makeRun("r_ig", "instagram", "carol", "2026-01-02T10:00:00.000Z"));

    await accountSite("carol", "instagram");
    await setFavorites("carol", ["1800000000000000001", "3400000000000000001"], true);
    await saveResume("carol", "Video/3400000000000000002_3400000000000000003.mp4", 12, 40);
    const album = await createAlbum("Best");
    await changeAlbumPosts(album.id, [{ account: "carol", key: "3400000000000000001" }], true);

    // Pretend `carol` was synced to Google Drive.
    await replaceDriveAccountFiles("carol", [
      {
        fileId: "drv1",
        account: "carol",
        path: "Image/1800000000000000001_1.jpg",
        name: "1800000000000000001_1.jpg",
        kind: "image",
        size: 7,
        mtimeMs: 1000,
        syncedAt: 1000,
      },
      {
        fileId: "drv2",
        account: "carol",
        path: "Image/2025/3400000000000000001.jpg",
        name: "3400000000000000001.jpg",
        kind: "image",
        size: 8,
        mtimeMs: 1000,
        syncedAt: 1000,
      },
    ]);

    const preview = await planAccountSplit("carol");
    expect(preview.ok).toBe(true);
    if (!preview.ok) throw new Error(preview.error);
    expect(preview.data.onDrive).toBe(true);
    expect(preview.data.unclassifiedFiles).toBe(1);
    expect(preview.data.groups).toEqual([
      expect.objectContaining({ site: "x", folder: "carol", keep: true, files: 1, runs: 1, archiveEntries: 1 }),
      expect.objectContaining({ site: "instagram", folder: "carol_instagram", keep: false, files: 2, runs: 1, archiveEntries: 2 }),
    ]);

    const split = await splitAccountFolder("carol");
    expect(split.ok).toBe(true);
    if (!split.ok) throw new Error(split.error);
    expect(split.data).toEqual({
      source: "carol",
      keptSite: "x",
      created: [{ site: "instagram", folder: "carol_instagram", files: 2, runs: 1, archiveEntries: 2 }],
      unclassifiedFiles: 1,
    });

    // Files and sidecars moved properly; unclassified file stayed in carol; empty Image/2025 removed.
    expect(await exists(join(box.media, "carol/Image/1800000000000000001_1.jpg"))).toBe(true);
    expect(await exists(join(box.media, "carol/Image/1800000000000000001_1.jpg.json"))).toBe(true);
    expect(await exists(join(box.media, "carol/Image/mystery_note.jpg"))).toBe(true);
    expect(await exists(join(box.media, "carol/Image/2025"))).toBe(false);
    expect(await exists(join(box.media, "carol_instagram/Image/2025/3400000000000000001.jpg"))).toBe(true);
    expect(await exists(join(box.media, "carol_instagram/Image/2025/3400000000000000001.jpg.json"))).toBe(true);
    expect(await exists(join(box.media, "carol_instagram/Video/3400000000000000002_3400000000000000003.mp4"))).toBe(true);

    // Archive tables are cleanly separated.
    expect(await readAllArchiveEntries(join(box.media, "carol/archive.sqlite3"))).toEqual(["twitter1800000000000000001_1"]);
    expect(await readAllArchiveEntries(join(box.media, "carol_instagram/archive.sqlite3"))).toEqual([
      "instagram3400000000000000001",
      "instagram3400000000000000002_3400000000000000003",
    ]);

    // Gallery marks & albums moved to the right accounts.
    const xMarks = await getAccountMarks("carol");
    const igMarks = await getAccountMarks("carol_instagram");
    expect(xMarks.site).toBe("x");
    expect(xMarks.favorites).toEqual(["1800000000000000001"]);
    expect(xMarks.resume).toEqual({});
    expect(igMarks.site).toBe("instagram");
    expect(igMarks.favorites).toEqual(["3400000000000000001"]);
    expect(igMarks.resume).toEqual({
      "Video/3400000000000000002_3400000000000000003.mp4": { position: 12, duration: 40 },
    });
    const updatedAlbum = await getAlbum(album.id);
    expect(updatedAlbum?.posts).toEqual([{ account: "carol_instagram", key: "3400000000000000001" }]);

    // Drive catalog hid moved file from `carol` without deleting X's file.
    const driveRemaining = await listDriveAccountFiles("carol");
    expect(driveRemaining.map((file) => file.path)).toEqual(["Image/1800000000000000001_1.jpg"]);

    // Update flow now updates X in `carol` and Instagram in `carol_instagram` independently!
    const allRuns = await listRuns(100);
    const accounts = await listAccounts();
    const xEntry = accounts.find((entry) => entry.folder === "carol")!;
    const igEntry = accounts.find((entry) => entry.folder === "carol_instagram")!;
    const xRuns = allRuns.filter((run) => (run.spec.folder ?? run.spec.account) === "carol");
    const igRuns = allRuns.filter((run) => (run.spec.folder ?? run.spec.account) === "carol_instagram");

    const settings = await getSettings();
    const xUpdate = buildUpdateSpec("carol", enrichLibraryEntry(xEntry, xRuns), xRuns, settings);
    const igUpdate = buildUpdateSpec("carol_instagram", enrichLibraryEntry(igEntry, igRuns), igRuns, settings);
    expect(xUpdate.ok).toBe(true);
    expect(igUpdate.ok).toBe(true);
    if (xUpdate.ok) expect(xUpdate.data.spec.site).toBe("x");
    if (igUpdate.ok) {
      expect(igUpdate.data.spec.site).toBe("instagram");
      expect(igUpdate.data.spec.folder).toBe("carol_instagram");
    }

    // Neither folder is mixed any longer.
    expect((await detectFolderSites(box.media, "carol", xRuns)).mixed).toBe(false);
    expect((await detectFolderSites(box.media, "carol_instagram", igRuns)).mixed).toBe(false);
    expect(await readdir(box.media)).toContain("carol_instagram");
  });
});
