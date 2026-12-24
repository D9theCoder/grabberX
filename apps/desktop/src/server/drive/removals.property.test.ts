import { rm } from "node:fs/promises";
import { join } from "node:path";
import { expect, vi } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { driveFileToRemove, findDriveFile, removeDriveFiles, unhideDriveFiles } from "@/server/drive/catalog";
import { applyDriveRemovals, askPhone } from "@/server/drive/removals";
import { createDevice, setDevicePermission } from "@/server/mobile/devices";
import { saveDriveEncryption } from "@/server/drive/settings";
import { connect, openDriveBox, sync } from "@/test/fake-drive";
import { put } from "@/test/kit";

vi.mock("server-only", () => ({}));

const ACCOUNT = "acct_one";
const PATH = "Image/100_1.jpg";
const LONG_AGO = 10 * 60_000;

holds(
  "a copy leaves Google Drive only when it was deleted here a while ago, is still gone, and every phone that downloads said it has none",
  [
    fc.record({
      asked: fc.boolean(),
      gone: fc.boolean(),
      undone: fc.boolean(),
      justNow: fc.boolean(),
      phones: fc.array(fc.record({ downloads: fc.boolean(), says: fc.constantFrom("has it", "has none", "nothing yet") }), { maxLength: 3 }),
    }),
  ],
  async ({ asked, gone, undone, justNow, phones }) => {
    const box = await openDriveBox();
    try {
      for (const name of ["gather.drive-removals", "gather.mobile.devices"]) delete (globalThis as unknown as Record<symbol, unknown>)[Symbol.for(name)];
      await put(box.media, `${ACCOUNT}/${PATH}`, "a photo");
      await connect(box.drive, [ACCOUNT]);
      await saveDriveEncryption(false);
      await sync();
      const copy = (await findDriveFile(ACCOUNT, PATH))!;
      expect(copy).toBeTruthy();

      if (gone) await rm(join(box.media, ACCOUNT, PATH));
      if (asked) await removeDriveFiles(ACCOUNT, [PATH], justNow ? Date.now() : Date.now() - LONG_AGO);
      if (undone) await unhideDriveFiles(ACCOUNT, [PATH]);
      for (const { downloads, says } of phones) {
        const { device } = await createDevice({ userAgent: "Phone", ip: "10.0.0.2", secure: true });
        await setDevicePermission(device.id, "canDownload", downloads);
        if (says === "nothing yet") continue;
        const { stamp, ids } = await askPhone(device.id);
        await askPhone(device.id, stamp, says === "has it" ? ids.map((_, index) => index) : []);
      }

      await applyDriveRemovals(box.media, true, new AbortController().signal);
      const free = phones.every(({ downloads, says }) => !downloads || says === "has none");
      const removed = asked && gone && !undone && !justNow && free;
      expect(box.drive.trashed).toEqual(removed ? [copy.fileId] : []);
      // What stays there because a phone has it is no longer listed here, and is asked about again.
      if (asked && gone && !undone) expect(await findDriveFile(ACCOUNT, PATH)).toBeNull();
      expect((await driveFileToRemove(ACCOUNT, PATH)) !== null).toBe(!removed);
    } finally {
      await box.remove();
    }
  },
  { runs: 40, timeout: 60_000 },
);
