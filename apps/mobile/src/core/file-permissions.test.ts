import { afterEach, describe, expect, it } from "vitest";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { PhoneFile } from "../../modules/phone-downloads";
import { mergeDriveFiles } from "./drive-files";
import type { DriveFile } from "./drive-files";
import { blockedActions, NEEDS_PC } from "./file-permissions";
import type { Listing } from "./listing";
import { mergePhoneFiles } from "./phone-files";

const file = (name: string): OfflineIndexFile => ({ id: `alice/Image/${name}`, account: "alice", folder: "Image", filename: name, kind: "image", size: 100, mtime: 5000, v: "64-1388" });
const [onDrive, onPcOnly, onPhone] = [file("1_1.jpg"), file("2_1.jpg"), file("3_1.jpg")];
const listing: Listing = {
  version: "1",
  fetchedAt: 0,
  accounts: [{ folder: "alice", layout: "byType", imageCount: 3, videoCount: 0, totalBytes: 300 }],
  files: [onDrive, onPcOnly, onPhone],
};
const driveFiles: DriveFile[] = [{ account: "alice", path: "Image/1_1.jpg", fileId: "f1", kind: "image", size: 100, mtime: 5000 }];
const phoneFile = (name: string) => ({ folder: "alice", path: `Image/${name}`, site: "x", size: 100, mtime: 5000, uri: `file:///${name}` }) as unknown as PhoneFile;

const none = { canFavorite: false, canManageFiles: false };
const all = { canFavorite: true, canManageFiles: true };
const detached = { unreachable: true, away: true, access: none, isWholeHere: () => false, isOnPc: (id: string) => listing.files.some((entry) => entry.id === id), mayDo: [] };
const connected = { unreachable: false, away: false, access: all, isWholeHere: () => false, isOnPc: (id: string) => listing.files.some((entry) => entry.id === id), mayDo: [] };

afterEach(() => {
  mergePhoneFiles(null, []);
  mergeDriveFiles(null, null, "app.drive");
});

describe("away from the PC", () => {
  it("saves, shares and favorites away from the PC, and deletes only this phone's own downloads when the PC doesn't let it delete", () => {
    mergeDriveFiles(listing, driveFiles, "app.drive");
    expect(blockedActions([onDrive], detached).transfer).toBeNull();
    expect(blockedActions([onPcOnly], detached).transfer).toBe(NEEDS_PC);
    expect(blockedActions([onDrive, onPcOnly], detached).transfer).toBe(NEEDS_PC);
    expect(blockedActions([onDrive, onPcOnly], { ...detached, isWholeHere: (entry) => entry === onPcOnly }).transfer).toBeNull();
    expect(blockedActions([], detached).transfer).toBeNull();

    expect(blockedActions([onPcOnly], detached).favorite).toBeNull();
    // At the start of the app, before the PC's address has timed out.
    expect(blockedActions([onPcOnly], { ...detached, unreachable: false }).favorite).toBeNull();

    mergePhoneFiles(listing, [phoneFile("3_1.jpg")]);
    mergeDriveFiles(listing, driveFiles, "app.drive");
    expect(blockedActions([onDrive], detached).remove).toContain("Can delete and rename");
    expect(blockedActions([onPhone], detached).remove).toBeNull();
    expect(blockedActions([onPhone, onDrive], detached).remove).toContain("Can delete and rename");
    // A file kept whole is still the PC's file.
    expect(blockedActions([onDrive], { ...detached, isWholeHere: () => true }).remove).toContain("Can delete and rename");

    // Allowed, the PC's files wait for it (ADR-60), and what this phone knows from Drive alone can't.
    const may = { ...detached, mayDo: ["canManageFiles"] as const };
    expect(blockedActions([onDrive, onPcOnly, onPhone], may).remove).toBeNull();
    expect(blockedActions([onDrive], { ...detached, mayDo: null }).remove).toBeNull();
    expect(blockedActions([file("9_9.jpg")], may).remove).toContain("only on Google Drive");
  });
});

describe("with the PC there", () => {
  it("goes by what the PC allows, and doesn't favorite what only this phone has", () => {
    expect(blockedActions([onPcOnly], connected)).toEqual({ transfer: null, favorite: null, remove: null });
    const refused = blockedActions([onPcOnly], { ...connected, access: none });
    expect(refused.transfer).toBeNull();
    expect(refused.favorite).toContain("Can change favorites");
    expect(refused.remove).not.toBeNull();

    mergePhoneFiles(listing, [phoneFile("9_1.jpg")]);
    expect(blockedActions([file("9_1.jpg")], connected).favorite).toContain("kept on the PC");
  });
});
