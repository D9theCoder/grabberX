"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { createOwnFolder, discardOwnFolder } from "@/server/own-files";

/** Makes an empty folder in the library. Its files follow through `/api/library/files`. */
export async function makeFolder(input: unknown): Promise<ActionResult<{ folder: string }>> {
  return createOwnFolder(input);
}

/** Nothing arrived in the folder that was made for it. */
export async function discardFolder(folder: string): Promise<void> {
  if (typeof folder !== "string") return;
  await discardOwnFolder(folder).catch((error: unknown) => console.warn(`grabberX: could not take back ${folder}.`, error));
  revalidatePath("/library", "layout");
}
