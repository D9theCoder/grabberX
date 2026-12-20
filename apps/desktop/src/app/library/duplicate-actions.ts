"use server";

import type { DuplicateScan } from "@grabberx/shared/lib/duplicates";
import { currentDuplicates, forgetDuplicates, startDuplicateScan } from "@/server/duplicates";

// Plain POSTs anything on 127.0.0.1 can send; none takes a path, and the gateway blocks them all.

export async function duplicateScanAction(): Promise<DuplicateScan> {
  return currentDuplicates();
}

export async function startDuplicateScanAction(): Promise<DuplicateScan> {
  return startDuplicateScan();
}

/** Takes deleted files out of the last result. */
export async function forgetDuplicatesAction(ids: string[]): Promise<void> {
  if (!Array.isArray(ids) || ids.length > 100_000 || !ids.every((id) => typeof id === "string")) return;
  forgetDuplicates(new Set(ids));
}
