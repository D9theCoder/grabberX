import "server-only";
import { isSinglesFolder } from "@grabberx/shared/lib/singles";
import type { ActionResult, LibraryEntry, Run, RunStatus, Settings } from "@grabberx/shared/lib/spec";
import { parseJobSpec } from "@grabberx/shared/lib/spec-schema";
import { applyUpdateLimit } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import { isSameTake, NOTHING_TAKEN, patchedTake, withTake } from "@grabberx/shared/lib/update-take";
import type { AccountTake, SavedTake, TakePatch } from "@grabberx/shared/lib/update-take";
import { activeSkipReason } from "@/lib/update-messages";
import type { FolderSource } from "@/lib/folder-source";
import { accountTake, buildUpdateSpec, folderKey, holdsNoAccount } from "@/lib/update-spec";
import type { UpdateAccountData, UpdateAllResult, UpdateAssumed, UpdatePlan, UpdateSkip } from "@/lib/update-spec";
import { readArchiveTip } from "@/server/archive";
import { movingFolders } from "@/server/folder-claims";
import { settleFolderSources } from "@/server/folder-site";
import { saveTakes } from "@/server/gallery-state";
import { listAccounts, moveAccountFolder } from "@/server/library";
import { rememberRename } from "@/server/phone-changes";
import { runQueue } from "@/server/run-queue";
import { globalSingleton } from "@/server/singleton";
import { hasSingles } from "@/server/singles-list";
import { getSettings, listRuns } from "@/server/store";

/**
 * Library commands the desktop Server Actions and the phone's gateway share: update one, some or all accounts, and
 * rename an account folder. They never call `revalidatePath`; the desktop actions do that around them.
 */

/** History retention caps runs at 2000, so one read for the whole update beats one read per folder. */
const ALL_RUNS = Number.MAX_SAFE_INTEGER;

interface UpdateContext {
  settings: Settings;
  accounts: LibraryEntry[];
  runs: Run[];
}

export interface QueueOptions {
  /** A phone asked for it, so the phone may stop it again. */
  remote?: boolean;
  /** Only the newest files or a date window, instead of everything new (`@grabberx/shared/lib/update-limits`). */
  limit?: UpdateLimit;
  /** What to change about what it takes, for good or for this once (`@grabberx/shared/lib/update-take`). */
  take?: TakePatch;
  /** Leave out paused accounts. On by default when every folder is asked for. */
  skipPaused?: boolean;
}

/** Folders with an enqueue in flight: the queue does not see a run until enqueue has created it. */
const enqueueing = globalSingleton("library.enqueueing", () => new Set<string>());

type QueueOutcome = { ok: true; runId: string } | { ok: false; active: RunStatus | null };

function alreadyActive(folder: string): string {
  return `An update for ${folder} is already queued or running.`;
}

/** With the whole history: whose folder it is goes by the first runs in it, not only the latest. */
async function loadContext(): Promise<UpdateContext> {
  const [settings, accounts, runs] = await Promise.all([getSettings(), listAccounts(), listRuns(ALL_RUNS)]);
  return { settings, accounts, runs };
}

/** Folders being moved or deleted (`@/server/folder-claims`). Nothing starts in one meanwhile. */
const moving = movingFolders();

/** Folders a phone's file is being written into. Updates may start there; a move or a delete waits. */
const receiving = globalSingleton("library.receiving", () => new Set<string>());

/** Claims a folder for one file from a phone. Null when it is being moved or deleted, or takes a file already. */
export function claimForPhone(folder: string): (() => void) | null {
  const key = folderKey(folder);
  if (moving.has(key) || receiving.has(key)) return null;
  receiving.add(key);
  return () => void receiving.delete(key);
}

/** Claims folders for a move or a delete. Null when one of them is claimed already or an update is being queued in it. */
export function claimFolders(...folders: string[]): (() => void) | null {
  const keys = folders.map(folderKey);
  if (keys.some((key) => moving.has(key) || enqueueing.has(key) || receiving.has(key))) return null;
  for (const key of keys) moving.add(key);
  return () => {
    for (const key of keys) moving.delete(key);
  };
}

/** Claims the folder while enqueue awaits, so a double tap cannot queue the same update twice. */
async function queueUpdate(folder: string, plan: UpdatePlan, options: QueueOptions): Promise<QueueOutcome> {
  const key = folderKey(folder);
  const active = runQueue.findActive(folder);
  if (active || enqueueing.has(key) || moving.has(key)) return { ok: false, active: active?.status ?? "queued" };

  enqueueing.add(key);
  try {
    const run = await runQueue.enqueue(plan.spec, options);
    return { ok: true, runId: run.id };
  } catch (error) {
    console.error(`grabberX: could not queue the update for ${folder}.`, error);
    return { ok: false, active: null };
  } finally {
    enqueueing.delete(key);
  }
}

export async function updateAccountFolder(folder: string, options: QueueOptions = {}): Promise<ActionResult<UpdateAccountData>> {
  if (typeof folder !== "string" || folder.trim() === "") return { ok: false, error: "This account isn't in the library." };
  // Cheap refusal before the scan: an active run means there is nothing to queue, unless there is a choice to keep.
  if (runQueue.findActive(folder) && (!options.take || options.take.once)) return { ok: false, error: alreadyActive(folder) };

  let context: UpdateContext;
  try {
    context = await loadContext();
  } catch (error) {
    console.error("grabberX: could not read the library.", error);
    return { ok: false, error: "The library couldn't be read." };
  }

  const entry = context.accounts.find((account) => folderKey(account.folder) === folderKey(folder));
  if (!entry) return { ok: false, error: "This account isn't in the library." };
  if (entry.remote) return { ok: false, error: "This account is only on Google Drive." };

  const archiveTip = await readArchiveTip(context.settings.mediaRoot, entry.folder);
  const from = (await settleFolderSources(context.settings.mediaRoot, [entry.folder], context.runs)).get(folderKey(entry.folder));
  const planned = await planFor(entry, context, { archiveTip, from }, options);
  if (!planned.ok) return planned;
  const { plan, take } = planned.data;
  if (take) await saveTakes([{ folder: entry.folder, take }]);

  const queued = await queueUpdate(entry.folder, plan, options);
  if (!queued.ok) {
    return { ok: false, error: queued.active ? `${alreadyActive(entry.folder)}${take ? " The next one takes what you chose." : ""}` : "The update couldn't be started." };
  }
  const assumedSite = plan.assumedSite;
  return { ok: true, data: assumedSite ? { runId: queued.runId, assumedSite } : { runId: queued.runId } };
}

/** An account's update with what was asked of it, and what is to be kept of that for the ones after it. */
async function planFor(
  entry: LibraryEntry,
  { runs, settings }: UpdateContext,
  known: { archiveTip?: Awaited<ReturnType<typeof readArchiveTip>>; from?: FolderSource },
  { limit, take: patch }: QueueOptions,
): Promise<ActionResult<{ plan: UpdatePlan; take?: SavedTake }>> {
  let from = known.from;
  let take: SavedTake | undefined;
  const now = patch && accountTake(entry.folder, entry, runs, settings, from);
  if (patch && now) {
    const next = patchedTake(now.site, now, patch);
    if (!next) return { ok: false, error: NOTHING_TAKEN };
    if (!isSameTake(next, now)) {
      const set = { ...next, at: Date.now() };
      if (!patch.once) take = set;
      from = { sites: [], guessed: false, ...from, take: set };
    }
  }
  const built = buildUpdateSpec(entry.folder, entry, runs, settings, { ...known, from, unlimited: limit !== undefined });
  if (!built.ok) return built;
  // For this once: the run says what the account takes otherwise, and the ones after it go by that.
  const spec = patch?.once && now && from?.take ? withTake(built.data.spec, from.take, now.usual) : built.data.spec;
  const plan = limited({ ...built.data, spec }, limit);
  return plan.ok ? { ok: true, data: { plan: plan.data, ...(take ? { take } : {}) } } : plan;
}

/** What the updates of these folders take now. Leaves out the ones without an account to update. */
export async function accountTakes(folders: readonly string[]): Promise<AccountTake[]> {
  const context = await loadContext();
  const wanted = new Set(folders.map(folderKey));
  const entries = context.accounts.filter((entry) => !entry.remote && wanted.has(folderKey(entry.folder)));
  const sources = await settleFolderSources(context.settings.mediaRoot, entries.map((entry) => entry.folder), context.runs);
  return entries.flatMap((entry) => {
    const take = accountTake(entry.folder, entry, context.runs, context.settings, sources.get(folderKey(entry.folder)));
    return take ? [{ folder: entry.folder, site: take.site, content: take.content, media: take.media, ...(take.limit ? { limit: take.limit } : {}) }] : [];
  });
}

/** Changes what the updates of these folders take from now on, and starts none. */
export async function changeTakes(folders: readonly string[], patch: TakePatch): Promise<ActionResult<{ changed: number }>> {
  const now = await accountTakes(folders);
  const at = Date.now();
  const next = now.map((take) => ({ take, patched: patchedTake(take.site, take, patch) }));
  if (next.some(({ patched }) => patched === null)) {
    const without = next.filter(({ patched }) => patched === null).map(({ take }) => take.folder);
    return { ok: false, error: now.length === 1 ? NOTHING_TAKEN : `Nothing would be left to take from ${without.slice(0, 3).join(", ")}${without.length > 3 ? ` and ${without.length - 3} more` : ""}.` };
  }
  const changed = next.flatMap(({ take, patched }) => (patched && !isSameTake(take, patched) ? [{ folder: take.folder, take: { ...patched, at } }] : []));
  await saveTakes(changed);
  return { ok: true, data: { changed: changed.length } };
}

/** The update narrowed to `limit`, checked again as any run is. */
function limited(plan: UpdatePlan, limit: UpdateLimit | undefined): ActionResult<UpdatePlan> {
  if (!limit) return { ok: true, data: plan };
  const parsed = parseJobSpec(applyUpdateLimit(plan.spec, limit));
  return parsed.ok ? { ok: true, data: { ...plan, spec: parsed.data } } : parsed;
}

/** Queues updates for the chosen library folders, or for every folder when `only` is left out. */
export async function updateAccountFolders(
  only: readonly string[] | undefined,
  options: QueueOptions = {},
): Promise<ActionResult<UpdateAllResult>> {
  let context: UpdateContext;
  try {
    context = await loadContext();
  } catch (error) {
    console.error("grabberX: could not read the library.", error);
    return { ok: false, error: "The library couldn't be read." };
  }

  const wanted = only ? new Set(only.map((folder) => folderKey(folder.trim()))) : null;
  const skipPaused = options.skipPaused ?? !only;
  let started = 0;
  const skipped: UpdateSkip[] = [];
  const assumed: UpdateAssumed[] = [];

  // One after another on purpose: the queue runs them serially anyway, and a bad folder must not stop
  // the rest. Sorted so every click queues in the same order.
  const entries = [...context.accounts]
    .filter((entry) => !wanted || wanted.has(folderKey(entry.folder)))
    .sort((a, b) => (a.folder < b.folder ? -1 : a.folder > b.folder ? 1 : 0));
  const sources = await settleFolderSources(context.settings.mediaRoot, entries.filter((entry) => !entry.remote).map((entry) => entry.folder), context.runs);
  // Read after the sources, which can take back a pause that was a mistake.
  const paused = new Set(skipPaused ? (await getSettings()).pausedAccounts.map(folderKey) : []);
  for (const entry of entries) {
    // Drive-only accounts have no local archive.sqlite3; never re-download them from scratch on "Update all".
    if (entry.remote) {
      if (wanted) skipped.push({ folder: entry.folder, reason: "This account is only on Google Drive." });
      continue;
    }
    if (paused.has(folderKey(entry.folder))) continue;
    if (!wanted && holdsNoAccount(entry.folder, sources.get(folderKey(entry.folder)))) continue;
    // Before the spec is built: a folder that is already running is a harmless skip, even when grabberX
    // could not rebuild its spec.
    const running = runQueue.findActive(entry.folder);
    if (running && !(options.take && !options.take.once)) {
      skipped.push({ folder: entry.folder, reason: activeSkipReason(running.status) });
      continue;
    }

    const archiveTip = await readArchiveTip(context.settings.mediaRoot, entry.folder);
    const planned = await planFor(entry, context, { archiveTip, from: sources.get(folderKey(entry.folder)) }, options);
    if (!planned.ok) {
      skipped.push({ folder: entry.folder, reason: planned.error });
      continue;
    }
    const { plan, take } = planned.data;
    if (take) await saveTakes([{ folder: entry.folder, take }]);

    const queued = await queueUpdate(entry.folder, plan, { remote: options.remote });
    if (!queued.ok) {
      skipped.push({ folder: entry.folder, reason: queued.active ? activeSkipReason(queued.active) : "The update couldn't be started." });
      continue;
    }

    started += 1;
    if (plan.assumedSite) assumed.push({ folder: entry.folder, site: plan.assumedSite });
  }

  return { ok: true, data: { started, skipped, assumed } };
}

export async function renameAccountFolder(from: string, to: string): Promise<ActionResult<{ folder: string }>> {
  if (typeof from !== "string" || typeof to !== "string") return { ok: false, error: "That folder name isn't valid." };
  const source = from.trim();
  const target = to.trim();
  if (isSinglesFolder(source) && (await hasSingles())) return { ok: false, error: `${source} keeps its name: files from single links are saved there.` };
  // A double tap cannot start two renames.
  const release = claimFolders(source, target);
  if (!release) return { ok: false, error: "One of these folders is busy. Try again in a moment." };
  try {
    await moveAccountFolder(source, target);
    await rememberRename(source, target).catch((error: unknown) => console.warn("grabberX: could not note the new name for phones.", error));
  } catch (error) {
    // Refusals throw messages written for inline display; the rename failure itself is logged in the library.
    return { ok: false, error: error instanceof Error ? error.message : "The folder couldn't be renamed." };
  } finally {
    release();
  }
  return { ok: true, data: { folder: target } };
}
