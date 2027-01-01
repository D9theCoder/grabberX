"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { TidyItem } from "@grabberx/shared/lib/singles";
import { albumName } from "@grabberx/shared/lib/album-name";
import type { KnownAccount } from "@grabberx/shared/lib/set-account";
import type { SplitPlan, SplitResult } from "@grabberx/shared/lib/site-split";
import { siteDef } from "@grabberx/shared/lib/sites";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { ActionResult, SiteId } from "@grabberx/shared/lib/spec";
import { updateLimitSchema } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import { takePatchSchema } from "@grabberx/shared/lib/update-take";
import type { AccountTake, TakePatch } from "@grabberx/shared/lib/update-take";
import type { JumpTarget } from "@/lib/quick-jump";
import { resultsOf, staleResults } from "@/lib/update-check";
import type { UpdateCheckState } from "@/lib/update-check";
import type { UpdateAccountData, UpdateAllResult } from "@/lib/update-spec";
import { deleteAccountFolder, restoreAccountFolder } from "@/server/account-removal";
import { planAccountSplit, splitAccountFolder } from "@/server/account-split";
import { accountTakes, changeTakes, renameAccountFolder, updateAccountFolder, updateAccountFolders } from "@/server/library-commands";
import { albumSummaries, peekAccountMarks } from "@/server/gallery-state";
import { namedAlbums } from "@/server/album-names";
import { accountOf, setFolderAccount } from "@/server/set-account";
import type { SetAccountAnswer } from "@/server/set-account";
import { planTidy, tidySingles } from "@/server/singles";
import { updateChecker } from "@/server/update-check";

// The logic lives in src/server/library-commands.ts, which the phone's gateway shares; these only refresh the pages.

interface Asked {
  limit?: UpdateLimit;
  take?: TakePatch;
}

const askedSchema = z.strictObject({ limit: updateLimitSchema.optional(), take: takePatchSchema.optional() });

function askedOf(value: unknown): ActionResult<Asked> {
  const parsed = askedSchema.safeParse(value ?? {});
  return parsed.success ? { ok: true, data: parsed.data } : { ok: false, error: parsed.error.issues[0]?.message ?? "Those limits can't be used. Check them and try again." };
}

/** `limit` narrows the run to the newest files or a date window, and `take` changes what it takes (`@grabberx/shared/lib/update-limits`, `update-take`). */
export async function updateAccount(folder: string, asked?: Asked): Promise<ActionResult<UpdateAccountData>> {
  const checked = askedOf(asked);
  if (!checked.ok) return checked;
  const result = await updateAccountFolder(folder, checked.data);
  if (result.ok) revalidatePath("/history");
  return result;
}

/** What the updates of these accounts take now. */
export async function readTakes(folders: unknown): Promise<ActionResult<AccountTake[]>> {
  try {
    return { ok: true, data: await accountTakes(foldersSchema.catch([]).parse(folders)) };
  } catch (error) {
    console.error("grabberX: could not read what updates take.", error);
    return { ok: false, error: "The library couldn't be read." };
  }
}

/** Changes what the updates of these accounts take, and starts none. */
export async function saveTakesOf(folders: unknown, take: unknown): Promise<ActionResult<{ changed: number }>> {
  const patch = takePatchSchema.safeParse(take);
  if (!patch.success) return { ok: false, error: "Those choices can't be saved. Check them and try again." };
  try {
    return await changeTakes(foldersSchema.catch([]).parse(folders), patch.data);
  } catch (error) {
    console.error("grabberX: could not keep what updates take.", error);
    return { ok: false, error: "The choice couldn't be saved. Try again." };
  }
}

export interface MoveAccountData {
  folder: string;
}

export async function moveAccount(from: string, to: string): Promise<ActionResult<MoveAccountData>> {
  const result = await renameAccountFolder(from, to);
  if (result.ok) revalidatePath("/library", "layout");
  return result;
}

/** What is known of the album's account, for Set account. */
export async function readAccount(folder: unknown): Promise<KnownAccount> {
  return typeof folder === "string" ? accountOf(folder) : {};
}

/** Says whose posts the album holds. */
export async function saveAccount(folder: unknown, linked: unknown): Promise<SetAccountAnswer> {
  const result = await setFolderAccount({ folder, linked });
  if (result.ok) revalidatePath("/library", "layout");
  return result;
}

/** Moves the account's folder to the Recycle Bin. `onDrive` counts its files that stay on Google Drive. */
export async function deleteAccount(folder: string): Promise<ActionResult<{ folder: string; onDrive: number }>> {
  const result = await deleteAccountFolder(folder);
  if (result.ok) revalidatePath("/library", "layout");
  return result;
}

/** Undo for `deleteAccount`. */
export async function restoreAccount(folder: string): Promise<ActionResult<{ folder: string }>> {
  const result = await restoreAccountFolder(folder);
  if (result.ok) revalidatePath("/library", "layout");
  return result;
}

const foldersSchema = z.array(z.string().max(64)).max(100_000);

/** Moves several folders to the Recycle Bin, one after another. One that can't go doesn't stop the others. */
export async function deleteAccounts(folders: unknown): Promise<{ deleted: string[]; problems: string[] }> {
  const deleted: string[] = [];
  const problems: string[] = [];
  for (const folder of foldersSchema.catch([]).parse(folders)) {
    const result = await deleteAccountFolder(folder);
    if (result.ok) deleted.push(result.data.folder);
    else problems.push(result.error);
  }
  if (deleted.length > 0) revalidatePath("/library", "layout");
  return { deleted, problems };
}

/** Undo for `deleteAccounts`. Answers the ones that came back. */
export async function restoreAccounts(folders: unknown): Promise<string[]> {
  const back: string[] = [];
  for (const folder of foldersSchema.catch([]).parse(folders)) if ((await restoreAccountFolder(folder)).ok) back.push(folder);
  if (back.length > 0) revalidatePath("/library", "layout");
  return back;
}

/** Where Ctrl+K can go: every account, last opened first, and the user's albums. */
export async function jumpTargets(): Promise<JumpTarget[]> {
  const [accounts, albums] = await Promise.all([namedAlbums(), albumSummaries({ save: false })]);
  const known = await Promise.all(accounts.map(async (album) => ({ ...album, openedAt: (await peekAccountMarks(album.folder)).openedAt ?? 0 })));
  known.sort((a, b) => b.openedAt - a.openedAt || a.folder.localeCompare(b.folder));
  return [
    ...known.map((album) => ({ name: albumName(album), folder: album.folder, detail: album.site ? siteDef(album.site).label : "", href: `/library/${encodeURIComponent(album.folder)}` })),
    ...albums.map(({ id, name }) => ({ name, detail: "Album", href: `/library?view=album&id=${id}` })),
  ];
}

const splitTargetsSchema = z.partialRecord(z.enum(SITE_IDS), z.string().max(64)).optional();

/** Dry-run breakdown of how a mixed-site folder would be separated. */
export async function previewSplitAccount(folder: string): Promise<ActionResult<SplitPlan>> {
  return planAccountSplit(folder);
}

/** Separates a mixed-site folder into one folder per site. */
export async function splitAccount(folder: string, targets?: unknown): Promise<ActionResult<SplitResult>> {
  const parsed = splitTargetsSchema.safeParse(targets);
  if (!parsed.success) return { ok: false, error: "Those folder names aren't valid." };
  const result = await splitAccountFolder(folder, parsed.data as Partial<Record<SiteId, string>> | undefined);
  if (result.ok) {
    revalidatePath("/library", "layout");
    revalidatePath("/history");
  }
  return result;
}

/** The folders that hold a single file of a link, which Tidy up would move to Singles. */
export async function previewTidy(): Promise<ActionResult<TidyItem[]>> {
  try {
    return { ok: true, data: await planTidy() };
  } catch (error) {
    console.error("grabberX: could not look for single files.", error);
    return { ok: false, error: "The library couldn't be looked through. Try again." };
  }
}

export async function tidyUp(folders: unknown): Promise<ActionResult<{ moved: number; left: number }>> {
  const parsed = foldersSchema.safeParse(folders);
  if (!parsed.success) return { ok: false, error: "Those folders aren't valid." };
  try {
    const data = await tidySingles(parsed.data);
    revalidatePath("/library", "layout");
    revalidatePath("/favorites");
    revalidatePath("/history");
    return { ok: true, data };
  } catch (error) {
    console.error("grabberX: could not tidy up.", error);
    return { ok: false, error: "The files couldn't be moved. Close anything using them and try again." };
  }
}

export async function updateAll(): Promise<ActionResult<UpdateAllResult>> {
  return updateFolders();
}

/** Queues updates for a chosen subset of library folders (or all folders when `folders` is omitted). */
/** `asked` as in `updateAccount`, for each of them. */
export async function updateSelected(folders: string[], asked?: Asked): Promise<ActionResult<UpdateAllResult>> {
  if (!Array.isArray(folders) || folders.length === 0) {
    return { ok: false, error: "Choose at least one account to update." };
  }
  const checked = askedOf(asked);
  return checked.ok ? updateFolders(folders, checked.data) : checked;
}

export async function startUpdateCheck(): Promise<UpdateCheckState> {
  return updateChecker.start();
}

/** Checks again the accounts the last check couldn't answer for, or the ones named. */
export async function recheckUnknown(folders?: unknown): Promise<UpdateCheckState> {
  const parsed = foldersSchema.optional().safeParse(folders);
  const state = await updateChecker.present();
  if (!parsed.success) return state;
  const unknown = resultsOf(state).flatMap((result) => (result.state === "unknown" ? [result.folder] : []));
  updateChecker.recheck(parsed.data ?? unknown);
  return updateChecker.present();
}

export async function updateCheckState(): Promise<UpdateCheckState> {
  return updateChecker.present();
}

export async function cancelUpdateCheck(): Promise<UpdateCheckState> {
  await updateChecker.cancel();
  return updateChecker.present();
}

/** Updates only the accounts the last check found new files for. */
export async function updateStale(): Promise<ActionResult<UpdateAllResult>> {
  const folders = staleResults(await updateChecker.present()).map((result) => result.folder);
  if (folders.length === 0) return { ok: false, error: "No account is waiting for an update. Check again." };
  return updateFolders(folders, { skipPaused: true });
}

async function updateFolders(
  only?: readonly string[],
  options?: { skipPaused?: boolean } & Asked,
): Promise<ActionResult<UpdateAllResult>> {
  const result = await updateAccountFolders(only, options);
  if (result.ok && result.data.started > 0) revalidatePath("/history");
  return result;
}
