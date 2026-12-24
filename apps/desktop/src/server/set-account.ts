import "server-only";
import { z } from "zod";
import { postKeyOf } from "@grabberx/shared/lib/gallery";
import type { AccountSource } from "@grabberx/shared/lib/gallery";
import { accountIdentity } from "@grabberx/shared/lib/own-files";
import type { KnownAccount } from "@grabberx/shared/lib/set-account";
import { isSinglesFolder } from "@grabberx/shared/lib/singles";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { ActionResult, LibraryEntry, Run, SiteId } from "@grabberx/shared/lib/spec";
import type { FolderSource } from "@/lib/folder-source";
import { enrichLibraryEntry, folderKey, runsForFolder } from "@/lib/update-spec";
import { settleFolderSources } from "@/server/folder-site";
import { listAccountMedia } from "@/server/gallery-media";
import { peekAccountMarks, setAccountSource } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { claimFolders } from "@/server/library-commands";
import { sourceOf } from "@/server/own-files";
import { runQueue } from "@/server/run-queue";
import { hasSingles } from "@/server/singles-list";
import { getSettings, listRuns, saveRun, updatePausedAccounts } from "@/server/store";
import { dropCheckResult } from "@/server/update-check-store";
import { forgetInCheckHistory } from "@/server/update-priority";

/**
 * Set account: the user says whose posts an album holds, where nothing else does, or where the account has another
 * username now (ADR-49). Only what updates ask for changes. No folder is renamed and no file is moved.
 */

const inputSchema = z.strictObject({
  folder: z.string().trim().min(1).max(64),
  linked: z.strictObject({ site: z.enum(SITE_IDS), account: z.string().trim().max(2048) }),
});

export interface AccountSet {
  folder: string;
  linked: { site: SiteId; account: string };
  /** The next update reads the whole account once: what is saved here says nothing about where it may stop. */
  readsAll: boolean;
}

export type SetAccountAnswer = ActionResult<AccountSet> | { ok: false; error: string; field: "account" };

interface Known {
  entry: LibraryEntry;
  runs: Run[];
  from?: FolderSource;
  /** Its username is someone else's by now. */
  reused: boolean;
}

async function read(folder: string): Promise<Known | null> {
  const [{ mediaRoot }, accounts, all] = await Promise.all([getSettings(), listAccounts(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const entry = accounts.find((account) => folderKey(account.folder) === folderKey(folder));
  if (!entry) return null;
  const from = entry.remote ? undefined : (await settleFolderSources(mediaRoot, [entry.folder], all, { save: false })).get(folderKey(entry.folder));
  const runs = runsForFolder(entry.folder, all);
  return { entry, runs, from, reused: enrichLibraryEntry(entry, runs, [], from?.source).health === "reused" };
}

/** What the form starts from. */
export async function accountOf(folder: string): Promise<KnownAccount> {
  const known = await read(folder);
  const source = known?.from?.source;
  const site = source?.site ?? known?.from?.sites[0];
  return { ...(site ? { site } : {}), ...(source?.account !== undefined ? { account: source.account } : {}), ...(known?.reused ? { reused: true } : {}) };
}

/** A post is called by what its file name says on its site, so favorites and albums have to go along to another site. */
async function newKeys(folder: string, before: SiteId | undefined, after: SiteId): Promise<Map<string, Set<string>>> {
  const keys = new Map<string, Set<string>>();
  if (before === after) return keys;
  for (const item of await listAccountMedia(folder, true)) {
    const [old, now] = [postKeyOf(item, before), postKeyOf(item, after)];
    const names = keys.get(old);
    if (names) names.add(now);
    else keys.set(old, new Set([now]));
  }
  return keys;
}

export async function setFolderAccount(input: unknown): Promise<SetAccountAnswer> {
  const parsed = inputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: "That account couldn't be set." };
  const { folder, linked } = parsed.data;
  if (isSinglesFolder(folder) && (await hasSingles())) return { ok: false, error: `${folder} holds single files from different pages, so it has no account.` };
  await runQueue.whenReady();
  const release = claimFolders(folder);
  if (!release) return { ok: false, error: `${folder} is busy. Try again in a moment.` };
  try {
    // What it downloads is about the account it was started for, and would be taken for the newer word.
    if (runQueue.findActive(folder)) return { ok: false, error: `${folder} is downloading. Set its account when that is done.` };
    const known = await read(folder);
    if (!known) return { ok: false, error: "This account isn't in the library." };
    if (known.entry.remote) return { ok: false, error: "This account is only on Google Drive." };
    const found = await sourceOf(linked, known.entry.folder);
    if (!found.ok) return { ...found, field: "account" };

    const own = known.entry.folder;
    const before = known.from?.source;
    const next = { site: found.data.site, account: found.data.account! };
    const same = before?.account !== undefined && accountIdentity(before) === accountIdentity(next);
    // Saved again although the site says that the name is another account's by now: then it is that one that is wanted.
    const other = same && known.reused;
    if (same && !other && !known.from!.guessed) return { ok: true, data: { folder: own, linked: { site: before.site, account: before.account! }, readsAll: false } };

    // With the site's number the next update tells by itself whether it is the same account under another name.
    const id = !other && before?.site === next.site ? before.id : undefined;
    const at = Date.now();
    const readsAll = (!same || other) && id === undefined;
    const marks = await peekAccountMarks(own);
    await setAccountSource(
      own,
      { ...next, ...(id === undefined ? {} : { id }), at } satisfies AccountSource,
      { keys: await newKeys(own, marks.source?.site ?? marks.site, next.site), ...(readsAll ? { gap: { at: new Date(at).toISOString() } } : {}) },
    );
    await resume(own, known.runs);
    dropCheckResult(own);
    await forgetInCheckHistory(own);
    return { ok: true, data: { folder: own, linked: next, readsAll } };
  } catch (error) {
    console.error(`grabberX: could not set the account of ${folder}.`, error);
    return { ok: false, error: "The account couldn't be saved. Try again." };
  } finally {
    release();
  }
}

/** grabberX paused it because the account it had wasn't there any more. A pause the person made stays. */
async function resume(folder: string, runs: readonly Run[]): Promise<void> {
  const paused = runs.filter((run) => run.pausedAccount);
  if (paused.length === 0) return;
  await updatePausedAccounts((current) => current.filter((name) => folderKey(name) !== folderKey(folder)));
  for (const run of paused) await saveRun({ ...run, pausedAccount: false });
}
