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
const detached = { unreachable: true, away: true, access: none, isWholeHere: () => false };
const connected = { unreachable: false, away: false, access: all, isWholeHere: () => false };

afterEach(() => {
  mergePhoneFiles(null, []);
  mergeDriveFiles(null, null, "app.drive");
});

describe("away from the PC", () => {
  it("saves and shares what Google Drive or this phone has", () => {
    mergeDriveFiles(listing, driveFiles, "app.drive");
    expect(blockedActions([onDrive], detached).transfer).toBeNull();
    expect(blockedActions([onPcOnly], detached).transfer).toBe(NEEDS_PC);
    expect(blockedActions([onDrive, onPcOnly], detached).transfer).toBe(NEEDS_PC);
    expect(blockedActions([onDrive, onPcOnly], { ...detached, isWholeHere: (entry) => entry === onPcOnly }).transfer).toBeNull();
    expect(blockedActions([], detached).transfer).toBeNull();
  });

  it("saves only what is on this phone without any connection", () => {
    mergeDriveFiles(listing, driveFiles, "app.drive", false);
    expect(blockedActions([onDrive], detached).transfer).toBe(NEEDS_PC);
    expect(blockedActions([onDrive], { ...detached, isWholeHere: () => true }).transfer).toBeNull();
  });

  it("takes favorites, whatever the PC last allowed", () => {
    expect(blockedActions([onPcOnly], detached).favorite).toBeNull();
    // At the start of the app, before the PC's address has timed out.
    expect(blockedActions([onPcOnly], { ...detached, unreachable: false }).favorite).toBeNull();
  });

  it("deletes only this phone's own downloads", () => {
    mergePhoneFiles(listing, [phoneFile("3_1.jpg")]);
    mergeDriveFiles(listing, driveFiles, "app.drive");
    expect(blockedActions([onDrive], detached).remove).toBe(NEEDS_PC);
    expect(blockedActions([onPhone], detached).remove).toBeNull();
    expect(blockedActions([onPhone, onDrive], detached).remove).toBe(NEEDS_PC);
    // A file kept whole is still the PC's file.
    expect(blockedActions([onDrive], { ...detached, isWholeHere: () => true }).remove).toBe(NEEDS_PC);
  });
});

describe("with the PC there", () => {
  it("goes by what the PC allows", () => {
    expect(blockedActions([onPcOnly], connected)).toEqual({ transfer: null, favorite: null, remove: null });
    const refused = blockedActions([onPcOnly], { ...connected, access: none });
    expect(refused.transfer).toBeNull();
    expect(refused.favorite).toContain("Can change favorites");
    expect(refused.remove).not.toBeNull();
  });

  it("doesn't favorite what only this phone has", () => {
    mergePhoneFiles(listing, [phoneFile("9_1.jpg")]);
    expect(blockedActions([file("9_1.jpg")], connected).favorite).toContain("kept on the PC");
  });
});
