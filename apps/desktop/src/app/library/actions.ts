"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import type { TidyItem } from "@grabberx/shared/lib/singles";
import type { SplitPlan, SplitResult } from "@grabberx/shared/lib/site-split";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { ActionResult, SiteId } from "@grabberx/shared/lib/spec";
import { updateLimitSchema } from "@grabberx/shared/lib/update-limits";
import type { UpdateLimit } from "@grabberx/shared/lib/update-limits";
import { staleResults } from "@/lib/update-check";
import type { UpdateCheckState } from "@/lib/update-check";
import type { UpdateAccountData, UpdateAllResult } from "@/lib/update-spec";
import { deleteAccountFolder, restoreAccountFolder } from "@/server/account-removal";
import { planAccountSplit, splitAccountFolder } from "@/server/account-split";
import { renameAccountFolder, updateAccountFolder, updateAccountFolders } from "@/server/library-commands";
import { planTidy, tidySingles } from "@/server/singles";
import { updateChecker } from "@/server/update-check";

// The logic lives in src/server/library-commands.ts, which the phone's gateway shares; these only refresh the pages.

/** `limit` narrows the run to the newest files or a date window; see `@grabberx/shared/lib/update-limits`. */
export async function updateAccount(folder: string, limit?: unknown): Promise<ActionResult<UpdateAccountData>> {
  let checked: UpdateLimit | undefined;
  if (limit !== undefined) {
    const parsed = updateLimitSchema.safeParse(limit);
    if (!parsed.success) return { ok: false, error: parsed.error.issues[0]?.message ?? "Those limits don't work." };
    checked = parsed.data;
  }
  const result = await updateAccountFolder(folder, { limit: checked });
  if (result.ok) revalidatePath("/history");
  return result;
}

export interface MoveAccountData {
  folder: string;
}

export async function moveAccount(from: string, to: string): Promise<ActionResult<MoveAccountData>> {
  const result = await renameAccountFolder(from, to);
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
  const parsed = z.array(z.string().max(64)).max(100_000).safeParse(folders);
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
export async function updateSelected(folders: string[]): Promise<ActionResult<UpdateAllResult>> {
  if (!Array.isArray(folders) || folders.length === 0) {
    return { ok: false, error: "Choose at least one account to update." };
  }
  return updateFolders(folders);
}

export async function startUpdateCheck(): Promise<UpdateCheckState> {
  return updateChecker.start();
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
  options?: { skipPaused: boolean },
): Promise<ActionResult<UpdateAllResult>> {
  const result = await updateAccountFolders(only, options);
  if (result.ok && result.data.started > 0) revalidatePath("/history");
  return result;
}
