"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/spec";
import type { UpdateAccountData, UpdateAllResult } from "@/lib/update-spec";
import { renameAccountFolder, updateAccountFolder, updateAccountFolders } from "@/server/library-commands";

// The logic lives in src/server/library-commands.ts, which the phone's gateway shares; these only refresh the pages.

export async function updateAccount(folder: string): Promise<ActionResult<UpdateAccountData>> {
  const result = await updateAccountFolder(folder);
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

async function updateFolders(only?: readonly string[]): Promise<ActionResult<UpdateAllResult>> {
  const result = await updateAccountFolders(only);
  if (result.ok && result.data.started > 0) revalidatePath("/history");
  return result;
}
