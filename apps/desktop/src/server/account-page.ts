import "server-only";
import { isSinglesFolder } from "@grabberx/shared/lib/singles";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { GalleryItem } from "@grabberx/shared/lib/gallery";
import { changesBetween } from "@/lib/gallery-changes";
import type { AccountChanges, AccountFacts, AccountFiles } from "@/lib/gallery-changes";
import { enrichLibraryEntry, folderKey, holdsOwnFiles, needsAccount, runsForFolder } from "@/lib/update-spec";
import { usernameOf } from "@/server/album-names";
import { settleFolderSources } from "@/server/folder-site";
import { singlesWebsites } from "@/server/singles-list";
import { completeAccountMeta, knownAccountMeta, listAccountMedia } from "@/server/gallery-media";
import { accountSite, getAccountMarks } from "@/server/gallery-state";
import { wasJustRemoved } from "@/server/account-removal";
import { MediaPathError, resolveMediaPath } from "@/server/media";
import { pageVersion } from "@/server/page-version";
import { remember } from "@/server/pool";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { getSettings, listRuns } from "@/server/store";
import { waitingOf } from "@/server/update-check-store";

/**
 * What an account page shows, whole for its first render and after that only what changed. A big account is megabytes
 * of file names, and a download adds to it every few seconds.
 */

/** Lists pages may still hold. Each shares its entries with the folder listing, so an old one costs little. */
const LISTS_KEPT = 24;

const lists = () => globalSingleton("account-page", () => ({ start: Date.now().toString(36), count: 0, kept: new Map<string, { account: string; items: GalleryItem[] }>() }));

function nameList(account: string, items: GalleryItem[]): string {
  const state = lists();
  // The start is part of the name: after a restart the page's list must not be taken for one of this run's.
  const token = `${state.start}.${(state.count += 1)}`;
  remember(state.kept, token, { account, items }, LISTS_KEPT);
  return token;
}

async function readAccount(account: string): Promise<{ facts: AccountFacts; items: GalleryItem[] }> {
  // Taken before the files are read: anything that changes while they load shows up as a newer version.
  const version = await pageVersion(`account:${account}`);
  const settings = await getSettings();
  const localDir = await resolveMediaPath(settings.mediaRoot, account, "")
    .then((resolved) => resolved.full)
    .catch((error: unknown) => {
      if (error instanceof MediaPathError && error.status === 404) return null;
      throw error;
    });
  const [items, marks, runs, archive] = await Promise.all([
    // The page refreshes as a run adds files; the walk decides how often a big account is read again.
    // Its folder may have gone with its last file: the page stays open, empty, so Undo is still there to press.
    listAccountMedia(account, true).catch((error: unknown) => {
      if (localDir === null && wasJustRemoved(account)) return [];
      throw error;
    }),
    getAccountMarks(account),
    listRuns(Number.MAX_SAFE_INTEGER),
    localDir ? stat(join(localDir, "archive.sqlite3")).catch(() => null) : Promise.resolve(null),
  ]);
  const from = localDir === null ? undefined : (await settleFolderSources(settings.mediaRoot, [account], runs)).get(folderKey(account));
  const entry = enrichLibraryEntry({ folder: account, layout: "unknown", lastRunAt: archive?.mtime.toISOString() }, runs, [], from?.source);
  const sites = from?.sites ?? [];
  const site = await accountSite(account, entry.site);
  const username = usernameOf(from, site);
  // Empty when a folder of that name is an account's own.
  const websites = isSinglesFolder(account) ? await singlesWebsites() : {};
  const facts: AccountFacts = {
    site,
    ...(sites.length > 1 ? { mixedSites: sites } : {}),
    marks,
    ...(Object.keys(websites).length > 0 ? { websites } : {}),
    ...(holdsOwnFiles(from) ? { ownFiles: true } : {}),
    ...(username !== undefined ? { account: username } : {}),
    ...(needsAccount(account, runsForFolder(account, runs), from) ? { needsAccount: true } : {}),
    lastRunAt: entry.lastRunAt,
    runStatus: runQueue.findActive(account)?.status,
    waiting: waitingOf(account),
    hasLocalFolder: localDir !== null,
    removed: localDir === null && items.length === 0,
    grouped: settings.groupPosts,
    now: Date.now(),
    version,
  };
  return { facts, items };
}

export async function loadAccountPage(account: string): Promise<{ facts: AccountFacts; files: AccountFiles }> {
  const { facts, items } = await readAccount(account);
  // Only what the on-disk index already has: no file is opened here, so the page renders at once.
  return { facts, files: { token: nameList(account, items), items, meta: await knownAccountMeta(account, items) } };
}

/** What changed since the list the page has. */
export async function accountChanges(account: string, have: string): Promise<AccountChanges> {
  const { facts, items } = await readAccount(account);
  const before = lists().kept.get(have);
  if (before?.account !== account) {
    return { ...facts, files: { token: nameList(account, items), items, removed: [], meta: await knownAccountMeta(account, items) } };
  }
  const changes = changesBetween(before.items, items);
  const unchanged = changes.items.length === 0 && changes.removed.length === 0;
  if (unchanged) remember(lists().kept, have, before, LISTS_KEPT);
  return {
    ...facts,
    files: {
      token: unchanged ? have : nameList(account, items),
      base: have,
      ...changes,
      // Their sizes are read now, so a new file gets its place at its real shape.
      meta: changes.items.length > 0 ? await completeAccountMeta(account, changes.items) : { dimensions: {}, durations: {} },
    },
  };
}
