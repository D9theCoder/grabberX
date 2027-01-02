import "server-only";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { join } from "node:path";
import type { SyncScope } from "@/lib/refresh";
import { accountStamp } from "@/server/gallery-media";
import { listAlbums, peekAccountMarks } from "@/server/gallery-state";
import { getDriveCatalogVersion } from "@/server/drive/catalog";
import { isDriveEnabled } from "@/server/drive/settings";
import { listAccounts } from "@/server/library";
import { mapLimit } from "@/server/pool";
import { runQueue } from "@/server/run-queue";
import { gatherHome, getSettings } from "@/server/store";
import { checkStore, waitingOf } from "@/server/update-check-store";

/**
 * A short fingerprint of what a page shows. The page renders with it and the browser asks again every few seconds,
 * so a page reloads its data only when the data changed. Reading it costs folder checks, never a file's content.
 */
export async function pageVersion(scope: SyncScope): Promise<string> {
  const parts =
    scope === "history" ? await historyParts() : scope === "library" ? await libraryParts() : await accountParts(scope.slice("account:".length));
  return createHash("sha1").update(JSON.stringify(parts)).digest("hex").slice(0, 16);
}

/** Which run records exist. A record only changes while its run is in the queue, which the callers add. */
async function runFiles(): Promise<string[]> {
  return readdir(join(gatherHome(), "runs")).catch(() => []);
}

async function historyParts(): Promise<unknown> {
  const queue = runQueue.list().map((run) => [run.id, run.status, run.stepIndex, run.counts]);
  return [await runFiles(), queue];
}

async function accountFingerprint(folder: string): Promise<unknown> {
  const [stamp, marks] = await Promise.all([
    accountStamp(folder).catch(() => "unreadable"),
    peekAccountMarks(folder),
  ]);
  // Resume points change while a video plays and must not reload the page under it.
  return [folder, stamp, marks.seenAt, marks.seenPosts ?? null, marks.favorites, marks.source?.site ?? marks.site ?? null, marks.source?.account ?? null, marks.source?.at ?? null];
}

async function libraryParts(): Promise<unknown> {
  const [accounts, runs, settings, driveEnabled, albums] = await Promise.all([listAccounts(), runFiles(), getSettings(), isDriveEnabled(), listAlbums({ save: false })]);
  const folders = await mapLimit(accounts, 8, (account) => accountFingerprint(account.folder));
  const queue = runQueue.list().map((run) => [run.id, run.status]);
  const driveTag = driveEnabled ? await getDriveCatalogVersion() : null;
  const waiting = [...checkStore.waiting.keys()].sort();
  return [folders, queue, runs.length, settings.pausedAccounts, settings.groupPosts, driveTag, waiting, albums];
}

async function accountParts(folder: string): Promise<unknown> {
  const active = runQueue.findActive(folder);
  const [fingerprint, settings] = await Promise.all([accountFingerprint(folder), getSettings()]);
  return [fingerprint, active ? [active.id, active.status] : null, settings.groupPosts, waitingOf(folder) ?? null];
}
