import "server-only";
import { moveCaptions } from "@/server/caption-index";
import { lstat, mkdir, readdir, readFile, rename, rmdir, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { AccountSource } from "@grabberx/shared/lib/gallery";
import { postInfoOf } from "@grabberx/shared/lib/post-info";
import { metadataPathOf, METADATA_MAX_BYTES } from "@grabberx/shared/lib/post-metadata";
import {
  archiveEntrySite,
  classifyFileSite,
  disambiguatedFolderName,
  extractArchiveSiteIds,
  siteOfSpec,
} from "@grabberx/shared/lib/site-split";
import type { SplitGroup, SplitPlan, SplitResult } from "@grabberx/shared/lib/site-split";
import { isPostLinkRun } from "@grabberx/shared/lib/shared-link";
import { validateAccount } from "@grabberx/shared/lib/sites";
import type { ActionResult, Run, SiteId } from "@grabberx/shared/lib/spec";
import { folderKey, runsForFolder } from "@/lib/update-spec";
import { invalidateArchiveCache, readAllArchiveEntries, writeArchiveFile } from "@/server/archive";
import { hideDriveFiles, listDriveAccountFiles } from "@/server/drive/catalog";
import { detectFolderSites } from "@/server/folder-site";
import { retryTransient } from "@/server/fs-retry";
import { splitAccountState } from "@/server/gallery-state";
import { forgetAccountDir } from "@/server/library";
import { claimFolders } from "@/server/library-commands";
import { readTree } from "@/server/media-tree";
import { isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { runQueue } from "@/server/run-queue";
import { getSettings, listRuns, reassignFolderRuns } from "@/server/store";
import { notifySyncChange } from "@/server/sync-bus";
import { dropCheckResult } from "@/server/update-check-store";
import { folderChanged } from "@/server/warm-signal";

const FOLDER_NAME_MESSAGE = "Folder names can use letters, numbers, dots, dashes and underscores, up to 64 characters.";

const isDirectory = async (path: string) => (await stat(path).catch(() => null))?.isDirectory() ?? false;

interface ClassifiedFile {
  relPath: string;
  name: string;
  fullPath: string;
  size: number;
  hasSidecar: boolean;
}

interface SiteBucket {
  site: SiteId;
  defaultFolder: string;
  keep: boolean;
  files: ClassifiedFile[];
  bytes: number;
  archiveEntries: string[];
  runs: Run[];
  /** The account when none of its runs is left. */
  named: AccountSource | undefined;
}

/** Whose account a part of the folder is, kept with it: its runs may be gone already, or go later. */
function sourceOfBucket({ runs, named }: SiteBucket): AccountSource | undefined {
  const spec = (runs.find((run) => !run.spec.simulate && !isPostLinkRun(run.spec)) ?? runs.find((run) => !isPostLinkRun(run.spec)))?.spec;
  return spec ? { site: spec.site, account: spec.account } : named;
}

interface SplitAnalysis {
  mediaRoot: string;
  source: string;
  sourceDir: string;
  keepSite: SiteId;
  buckets: SiteBucket[];
  unclassified: ClassifiedFile[];
  unclassifiedBytes: number;
  onDrive: boolean;
}

async function readSidecarCategory(fullMediaPath: string): Promise<unknown> {
  const sidecar = metadataPathOf(fullMediaPath);
  const info = await lstat(sidecar).catch(() => null);
  if (!info?.isFile() || info.size > METADATA_MAX_BYTES) return undefined;
  try {
    const parsed = JSON.parse(await readFile(sidecar, "utf8")) as { category?: unknown };
    return parsed?.category;
  } catch {
    return undefined;
  }
}

async function existingFolderNames(mediaRoot: string): Promise<Set<string>> {
  const entries = await readdir(mediaRoot, { withFileTypes: true }).catch(() => []);
  return new Set(entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name));
}

async function analyzeSplit(rawFolder: string): Promise<ActionResult<SplitAnalysis>> {
  const source = rawFolder.trim();
  if (!isValidFolderName(source) || isReserved(source)) {
    return { ok: false, error: `"${source}" isn't a folder in the library.` };
  }

  const [settings, runs] = await Promise.all([getSettings(), listRuns(Number.MAX_SAFE_INTEGER)]);
  let sourceDir: string;
  try {
    sourceDir = resolveAccountDir(settings.mediaRoot, source);
  } catch {
    return { ok: false, error: `"${source}" isn't a folder in the library.` };
  }

  if (!(await isDirectory(sourceDir))) {
    return { ok: false, error: `"${source}" isn't a folder in the library anymore. Refresh and try again.` };
  }

  const siteInfo = await detectFolderSites(settings.mediaRoot, source, runs);
  if (!siteInfo.mixed || siteInfo.sites.length < 2) {
    return { ok: false, error: `"${source}" only has downloads from one site, so there is nothing to split.` };
  }

  const archivePath = join(sourceDir, "archive.sqlite3");
  let archiveEntries: string[] = [];
  if ((await stat(archivePath).catch(() => null))?.isFile()) {
    try {
      archiveEntries = readAllArchiveEntries(archivePath);
    } catch {
      return { ok: false, error: `The download archive in "${source}" couldn't be read. Close anything using it and try again.` };
    }
  }

  const keepSite = siteInfo.sites[0]!;
  // The folder has the one name both sites' accounts share, unless a run or an earlier look at it says otherwise.
  const named = (site: SiteId): AccountSource | undefined => {
    if (site === "url") return undefined;
    const valid = validateAccount(site, siteInfo.source?.account ?? source);
    return valid.ok ? { site, account: valid.account } : undefined;
  };
  const archiveIds = extractArchiveSiteIds(archiveEntries);
  const taken = await existingFolderNames(settings.mediaRoot);
  taken.add(source);

  const bySite = new Map<SiteId, SiteBucket>();
  for (const site of siteInfo.sites) {
    const keep = site === keepSite;
    const defaultFolder = keep ? source : disambiguatedFolderName(source, site, taken);
    if (!keep) taken.add(defaultFolder);
    bySite.set(site, { site, defaultFolder, keep, files: [], bytes: 0, archiveEntries: [], runs: [], named: keep ? (siteInfo.source ?? named(site)) : named(site) });
  }

  for (const entry of archiveEntries) {
    const entrySite = archiveEntrySite(entry);
    const bucket = (entrySite && bySite.get(entrySite)) || bySite.get(keepSite)!;
    bucket.archiveEntries.push(entry);
  }

  const tree = await readTree(sourceDir);
  const unclassified: ClassifiedFile[] = [];
  let unclassifiedBytes = 0;

  for (const folder of tree.folders) {
    const described = new Set(folder.described);
    for (const file of folder.files) {
      const fullPath = join(folder.dir, file.name);
      const hasSidecar = described.has(file.name);
      let matched = classifyFileSite(file.name, siteInfo.sites, archiveIds);
      if (matched === null && hasSidecar) {
        const category = await readSidecarCategory(fullPath);
        matched = classifyFileSite(file.name, siteInfo.sites, archiveIds, category);
      }
      const item: ClassifiedFile = {
        relPath: `${folder.prefix}${file.name}`,
        name: file.name,
        fullPath,
        size: file.size,
        hasSidecar,
      };
      if (matched !== null) {
        const bucket = bySite.get(matched)!;
        bucket.files.push(item);
        bucket.bytes += file.size;
      } else {
        unclassified.push(item);
        unclassifiedBytes += file.size;
      }
    }
  }

  for (const run of runsForFolder(source, runs)) {
    const runSite = siteOfSpec(run.spec);
    const bucket = bySite.get(runSite) ?? bySite.get(keepSite)!;
    bucket.runs.push(run);
  }

  const onDrive = (await listDriveAccountFiles(source)).length > 0;
  return {
    ok: true,
    data: {
      mediaRoot: settings.mediaRoot,
      source,
      sourceDir,
      keepSite,
      buckets: [...bySite.values()],
      unclassified,
      unclassifiedBytes,
      onDrive,
    },
  };
}

/** Builds a dry-run preview showing how `folder` will be separated by site before moving anything. */
export async function planAccountSplit(folder: string): Promise<ActionResult<SplitPlan>> {
  if (typeof folder !== "string" || folder.trim() === "") {
    return { ok: false, error: "Choose an account folder to split." };
  }
  const analyzed = await analyzeSplit(folder);
  if (!analyzed.ok) return analyzed;
  const { source, buckets, unclassified, unclassifiedBytes, onDrive } = analyzed.data;
  const groups: SplitGroup[] = buckets.map((bucket) => ({
    site: bucket.site,
    folder: bucket.defaultFolder,
    keep: bucket.keep,
    files: bucket.files.length,
    bytes: bucket.bytes,
    archiveEntries: bucket.archiveEntries.length,
    runs: bucket.runs.length,
  }));
  return {
    ok: true,
    data: { source, groups, unclassifiedFiles: unclassified.length, unclassifiedBytes, onDrive },
  };
}

async function removeEmptySubdirs(dir: string, isRoot = true): Promise<void> {
  const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith(".")) {
      await removeEmptySubdirs(join(dir, entry.name), false);
    }
  }
  if (isRoot) return;
  const after = await readdir(dir).catch(() => null);
  if (after && after.length === 0) {
    await rmdir(dir).catch(() => {});
  }
}

async function moveFile(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await retryTransient(() => rename(from, to), { attempts: 3, delayMs: 150 });
}

function favoriteKeysForFile(file: ClassifiedFile, site: SiteId, keepSite: SiteId, keptKeys: ReadonlySet<string>): string[] {
  const keys = [file.relPath];
  const ownId = postInfoOf(file.name, site)?.id;
  if (ownId) keys.push(ownId);
  // If favorites were saved while gallery.json still held the wrong site, move that key too unless a kept file shares it.
  const otherId = postInfoOf(file.name, keepSite)?.id;
  if (otherId && !keptKeys.has(otherId)) keys.push(otherId);
  return keys;
}

/**
 * Separates a folder that holds downloads from multiple sites into one folder per site.
 * Keeps the original (oldest) site in `folder` and moves each additional site's files, sidecars,
 * archive entries, run history, and gallery marks into its own folder so every site updates cleanly.
 */
export async function splitAccountFolder(
  folder: string,
  customTargets?: Partial<Record<SiteId, string>>,
): Promise<ActionResult<SplitResult>> {
  if (typeof folder !== "string" || folder.trim() === "") {
    return { ok: false, error: "Choose an account folder to split." };
  }
  const analyzed = await analyzeSplit(folder);
  if (!analyzed.ok) return analyzed;
  const { mediaRoot, source, sourceDir, keepSite, buckets, unclassified, onDrive } = analyzed.data;

  const moveBuckets = buckets.filter((bucket) => !bucket.keep);
  const keepBucket = buckets.find((bucket) => bucket.keep)!;

  // Validate all destination folder names before touching disk.
  const targetMap = new Map<SiteId, { folder: string; dir: string; bucket: SiteBucket }>();
  const seenKeys = new Set<string>([folderKey(source)]);
  for (const bucket of moveBuckets) {
    const rawTarget = customTargets?.[bucket.site]?.trim() || bucket.defaultFolder;
    if (!isValidFolderName(rawTarget)) return { ok: false, error: FOLDER_NAME_MESSAGE };
    if (isReserved(rawTarget)) {
      return { ok: false, error: `"${rawTarget}" is used by the app itself. Choose a different folder name.` };
    }
    const key = folderKey(rawTarget);
    if (seenKeys.has(key)) {
      return { ok: false, error: `Choose a unique folder name for each site ("${rawTarget}" is already used).` };
    }
    seenKeys.add(key);
    let targetDir: string;
    try {
      targetDir = resolveAccountDir(mediaRoot, rawTarget);
    } catch {
      return { ok: false, error: FOLDER_NAME_MESSAGE };
    }
    if (await isDirectory(targetDir)) {
      return { ok: false, error: `"${rawTarget}" already exists. Choose a different folder name.` };
    }
    targetMap.set(bucket.site, { folder: rawTarget, dir: targetDir, bucket });
  }

  const allFolders = [source, ...[...targetMap.values()].map((entry) => entry.folder)];
  const release = claimFolders(...allFolders);
  if (!release) {
    return { ok: false, error: "One of these folders is busy. Try again in a moment." };
  }

  try {
    for (const name of allFolders) {
      if (runQueue.findActive(name)) {
        return { ok: false, error: `An update for ${name} is queued or running. Wait for it to finish, then split again.` };
      }
    }

    const moved: Array<{ from: string; to: string }> = [];
    const createdRoots: string[] = [];

    try {
      for (const { dir, bucket } of targetMap.values()) {
        await mkdir(dir, { recursive: true });
        createdRoots.push(dir);
        for (const file of bucket.files) {
          const dst = join(dir, file.relPath);
          await moveFile(file.fullPath, dst);
          moved.push({ from: file.fullPath, to: dst });
          if (file.hasSidecar) {
            const sidecarSrc = metadataPathOf(file.fullPath);
            if ((await lstat(sidecarSrc).catch(() => null))?.isFile()) {
              const sidecarDst = metadataPathOf(dst);
              await moveFile(sidecarSrc, sidecarDst);
              moved.push({ from: sidecarSrc, to: sidecarDst });
            }
          }
        }
      }
    } catch (error) {
      // Roll back every file moved so far if anything fails midway.
      for (let i = moved.length - 1; i >= 0; i -= 1) {
        const pair = moved[i]!;
        await moveFile(pair.to, pair.from).catch(() => {});
      }
      for (const dir of createdRoots) {
        await removeEmptySubdirs(dir, false).catch(() => {});
      }
      console.error(`grabberX: could not split ${source}.`, error);
      return { ok: false, error: `"${source}" couldn't be split. Close anything using the folder and try again.` };
    }

    // Write each target's archive and replace the source archive with only the kept site's entries.
    try {
      for (const { dir, bucket } of targetMap.values()) {
        await writeArchiveFile(join(dir, "archive.sqlite3"), bucket.archiveEntries);
      }
      await writeArchiveFile(join(sourceDir, "archive.sqlite3"), keepBucket.archiveEntries);
    } catch (error) {
      console.error(`grabberX: could not split archive.sqlite3 for ${source}.`, error);
      return { ok: false, error: `Files were moved, but the download archive in "${source}" couldn't be updated.` };
    }

    invalidateArchiveCache(mediaRoot, source);
    for (const { folder: target } of targetMap.values()) invalidateArchiveCache(mediaRoot, target);

    await removeEmptySubdirs(sourceDir, true).catch(() => {});

    // Reassign run history per site.
    const runAssignments = new Map<string, string>();
    for (const { folder: target, bucket } of targetMap.values()) {
      for (const run of bucket.runs) runAssignments.set(run.id, target);
    }
    await reassignFolderRuns(source, runAssignments).catch((error: unknown) => {
      console.warn(`grabberX: could not reassign run history after splitting ${source}.`, error);
    });

    // Split remembered site, favorites, resume points, and album links in gallery.json.
    const keptPostKeys = new Set<string>();
    for (const file of [...keepBucket.files, ...unclassified]) {
      keptPostKeys.add(file.relPath);
      const id = postInfoOf(file.name, keepSite)?.id;
      if (id) keptPostKeys.add(id);
    }
    const stateSplits = [...targetMap.values()].map(({ folder: target, bucket }) => {
      const movedPaths = new Set(bucket.files.map((file) => file.relPath));
      const movedFavoriteKeys = new Set<string>();
      for (const file of bucket.files) {
        for (const key of favoriteKeysForFile(file, bucket.site, keepSite, keptPostKeys)) {
          movedFavoriteKeys.add(key);
        }
      }
      return { folder: target, site: bucket.site, source: sourceOfBucket(bucket), movedPaths, movedFavoriteKeys };
    });
    await splitAccountState(source, keepSite, sourceOfBucket(keepBucket), stateSplits).catch((error: unknown) => {
      console.warn(`grabberX: could not split gallery marks after splitting ${source}.`, error);
    });

    for (const { folder: target, movedFavoriteKeys } of stateSplits) {
      await moveCaptions(source, target, (post) => (movedFavoriteKeys.has(post) ? post : null)).catch((error: unknown) => {
        console.warn(`grabberX: could not move captions after splitting ${source}.`, error);
      });
    }

    // Hide moved paths from the source folder's local Drive catalog so they don't reappear as remote-only ghosts.
    if (onDrive) {
      const allMovedPaths = [...targetMap.values()].flatMap(({ bucket }) => bucket.files.map((file) => file.relPath));
      await hideDriveFiles(source, allMovedPaths).catch((error: unknown) => {
        console.warn(`grabberX: could not update Google Drive catalog after splitting ${source}.`, error);
      });
    }

    // Clear directory/media/update-check caches and wake open pages.
    await forgetAccountDir(source, sourceDir);
    dropCheckResult(source);
    folderChanged(sourceDir);
    for (const { folder: target, dir } of targetMap.values()) {
      await forgetAccountDir(target, dir);
      dropCheckResult(target);
      folderChanged(dir);
    }
    notifySyncChange();

    const created = [...targetMap.values()].map(({ folder: target, bucket }) => ({
      site: bucket.site,
      folder: target,
      files: bucket.files.length,
      runs: bucket.runs.length,
      archiveEntries: bucket.archiveEntries.length,
    }));
    return {
      ok: true,
      data: { source, keptSite: keepSite, created, unclassifiedFiles: unclassified.length },
    };
  } finally {
    release();
  }
}
