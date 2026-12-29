import "server-only";
import { lstat, mkdir, rename } from "node:fs/promises";
import { extname, join } from "node:path";
import { mediaKindOf } from "@grabberx/shared/lib/media-types";
import { metadataPathOf } from "@grabberx/shared/lib/post-metadata";
import { isSinglesFolder, mayBeSingle, SINGLES_FOLDER, singleTitle, siteNameOf } from "@grabberx/shared/lib/singles";
import type { TidyItem } from "@grabberx/shared/lib/singles";
import { folderNameFor } from "@grabberx/shared/lib/sites";
import type { Run } from "@grabberx/shared/lib/spec";
import { folderKey, runsForFolder } from "@/lib/update-spec";
import { removeEmptiedFolder } from "@/server/account-removal";
import { invalidateArchiveCache, readAllArchiveEntries, writeArchiveFile } from "@/server/archive";
import { hideDriveFiles } from "@/server/drive/catalog";
import { retryTransient } from "@/server/fs-retry";
import { moveCaptions } from "@/server/caption-index";
import { moveFileMarks, peekAccountMarks } from "@/server/gallery-state";
import { forgetAccountDir, listAccounts } from "@/server/library";
import { claimFolders } from "@/server/library-commands";
import { forgetTree, readTree } from "@/server/media-tree";
import { resolveAccountDir } from "@/server/paths";
import { serial } from "@/server/pool";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { hasSingles, rememberSingle } from "@/server/singles-list";
import { getSettings, listRuns, reassignFolderRuns } from "@/server/store";
import { notifySyncChange } from "@/server/sync-bus";
import { dropCheckResult } from "@/server/update-check-store";
import { folderChanged } from "@/server/warm-signal";

/**
 * Moves the file of a link that gave only one into the shared folder Singles (ADR-44). How many files a link gives is
 * known only once it is downloaded, so a run saves into its own folder first and the file moves when it has ended.
 */

interface Single {
  folder: string;
  url: string;
  /** Account-relative. */
  path: string;
  name: string;
  size: number;
}

/** One at a time: two links that end together both add to the archive of Singles. */
const line = globalSingleton("singles.line", serial);

const exists = async (path: string) => (await lstat(path).catch(() => null)) !== null;

async function filesOf(dir: string): Promise<Omit<Single, "folder" | "url">[]> {
  await forgetTree(dir);
  const { folders } = await readTree(dir);
  return folders.flatMap((folder) => folder.files.map((file) => ({ path: `${folder.prefix}${file.name}`, name: file.name, size: file.size })));
}

/** The folder's one file and its link, when every download in it was of such a link. */
async function singleIn(mediaRoot: string, folder: string, runs: readonly Run[]): Promise<Single | null> {
  const own = runsForFolder(folder, runs).filter((run) => !run.spec.simulate);
  if (own.some((run) => !mayBeSingle(run.spec))) return null;
  // Its runs may be pruned: then what was settled about the folder still names the link.
  const marks = await peekAccountMarks(folder);
  if (marks.own) return null;
  const source = own.length > 0 ? null : marks.source;
  const url = (own.find((run) => run.counts.saved > 0) ?? own[0])?.spec.account ?? (source?.account && mayBeSingle({ site: source.site, account: source.account, folder }) ? source.account : null);
  if (!url) return null;
  const files = await filesOf(resolveAccountDir(mediaRoot, folder));
  return files.length === 1 ? { folder, url, ...files[0]! } : null;
}

/** Singles may be the name of an account someone already has. Its files are never mixed with these. */
async function isFree(mediaRoot: string): Promise<boolean> {
  if (await hasSingles()) return true;
  const dir = resolveAccountDir(mediaRoot, SINGLES_FOLDER);
  return !(await exists(dir)) || (await filesOf(dir)).length === 0;
}

async function freeName(dir: string, name: string): Promise<string> {
  const extension = extname(name);
  const base = name.slice(0, name.length - extension.length);
  for (let at = 1; ; at += 1) {
    const candidate = at === 1 ? name : `${base}_${at}${extension}`;
    if (!(await exists(join(dir, candidate)))) return candidate;
  }
}

const moveFile = (from: string, to: string) => retryTransient(() => rename(from, to), { attempts: 3, delayMs: 150 });

const readArchive = async (file: string) => ((await exists(file)) ? readAllArchiveEntries(file) : []);

/** `ending` is the run this follows, whose own record its caller still has to save. */
async function move(mediaRoot: string, single: Single, ending?: string): Promise<boolean> {
  const { folder, url } = single;
  const [from, to] = [resolveAccountDir(mediaRoot, folder), resolveAccountDir(mediaRoot, SINGLES_FOLDER)];
  const release = claimFolders(folder, SINGLES_FOLDER);
  if (!release) return false;
  try {
    const keys = new Set([folderKey(folder), folderKey(SINGLES_FOLDER)]);
    if (runQueue.list().some((run) => run.id !== ending && keys.has(folderKey(folderNameFor(run.spec))))) return false;

    const parent = mediaKindOf(single.name) === "video" ? "Video" : "Image";
    await mkdir(join(to, parent), { recursive: true });
    const name = await freeName(join(to, parent), single.name);
    const path = `${parent}/${name}`;
    // The archive first: an entry too many costs nothing while the file is still in its own folder.
    const archive = join(to, "archive.sqlite3");
    await writeArchiveFile(archive, [...new Set([...(await readArchive(archive)), ...(await readArchive(join(from, "archive.sqlite3")))])]);
    await moveFile(join(from, single.path), join(to, path));
    const notes = metadataPathOf(join(from, single.path));
    if (await exists(notes)) await moveFile(notes, metadataPathOf(join(to, path))).catch(() => {});

    const warn = (what: string) => (error: unknown) => console.warn(`grabberX: could not ${what} after moving a file to Singles.`, error);
    await rememberSingle(path, url).catch(warn("keep the link"));
    await moveFileMarks(folder, single.path, SINGLES_FOLDER, path).catch(warn("move favorites"));
    await moveCaptions(folder, SINGLES_FOLDER, (post) => (post === single.path ? path : post)).catch(warn("move captions"));
    const others = runsForFolder(folder, await listRuns(Number.MAX_SAFE_INTEGER)).filter((run) => run.id !== ending);
    await reassignFolderRuns(folder, new Map(others.map((run) => [run.id, SINGLES_FOLDER]))).catch(warn("update run history"));
    await hideDriveFiles(folder, [single.path]).catch(warn("update the Google Drive catalog"));
    for (const [account, dir] of [[folder, from], [SINGLES_FOLDER, to]] as const) {
      invalidateArchiveCache(mediaRoot, account);
      await forgetAccountDir(account, dir);
      dropCheckResult(account);
      folderChanged(dir);
    }
    return true;
  } finally {
    release();
  }
}

/** After a run has ended well: the folder its file is in now, or null when it stays where it is. */
export function settleSingle(run: Run): Promise<string | null> {
  return line(async () => {
    const folder = folderNameFor(run.spec);
    if (run.spec.simulate || isSinglesFolder(folder) || !mayBeSingle(run.spec)) return null;
    const { mediaRoot } = await getSettings();
    if (!(await exists(resolveAccountDir(mediaRoot, folder)))) return null;
    const runs = (await listRuns(Number.MAX_SAFE_INTEGER)).filter((other) => other.id !== run.id);
    const single = await singleIn(mediaRoot, folder, [run, ...runs]);
    if (!single || !(await isFree(mediaRoot)) || !(await move(mediaRoot, single, run.id))) return null;
    return SINGLES_FOLDER;
  });
}

/** Lets go of the folder a file left, once no run counts as its own. */
export async function dropEmptied(folder: string): Promise<void> {
  const result = await removeEmptiedFolder(folder);
  if (!result.ok) console.warn(`grabberX: the folder of a file that moved to Singles stays. ${result.error}`);
  notifySyncChange();
}

async function findSingles(): Promise<{ mediaRoot: string; singles: Single[] }> {
  const [{ mediaRoot }, accounts, runs] = await Promise.all([getSettings(), listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  if (!(await isFree(mediaRoot))) return { mediaRoot, singles: [] };
  const singles: Single[] = [];
  for (const { folder, remote } of accounts) {
    if (remote || isSinglesFolder(folder) || runQueue.findActive(folder)) continue;
    const single = await singleIn(mediaRoot, folder, runs).catch(() => null);
    if (single) singles.push(single);
  }
  return { mediaRoot, singles };
}

/** What Tidy up would move. Nothing is changed. */
export async function planTidy(): Promise<TidyItem[]> {
  await runQueue.whenReady();
  return (await findSingles()).singles.map(({ folder, name, url, size }) => ({ folder, title: singleTitle(name), site: siteNameOf(url), bytes: size }));
}

/** Moves the files of the folders the user agreed to. Each is looked at again first. */
export function tidySingles(folders: readonly string[]): Promise<{ moved: number; left: number }> {
  return line(async () => {
    const wanted = new Set(folders.map(folderKey));
    const { mediaRoot, singles } = await findSingles();
    let moved = 0;
    for (const single of singles.filter(({ folder }) => wanted.has(folderKey(folder)))) {
      const done = await move(mediaRoot, single).catch((error: unknown) => {
        console.error("grabberX: could not move a file to Singles.", error);
        return false;
      });
      if (!done) continue;
      moved += 1;
      await dropEmptied(single.folder);
    }
    return { moved, left: wanted.size - moved };
  });
}
