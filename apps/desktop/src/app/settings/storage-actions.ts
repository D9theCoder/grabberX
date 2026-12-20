"use server";

import type { ActionResult } from "@grabberx/shared/lib/spec";
import { PC_CLEARABLE, PC_LIMITED } from "@grabberx/shared/lib/storage";
import { clearStorage, setStorageLimit } from "@/server/storage";

async function answer(work: () => Promise<void>, otherwise: string): Promise<ActionResult<null>> {
  try {
    await work();
    return { ok: true, data: null };
  } catch (error) {
    // A refusal is written for display; a file system error carries a code and a path instead.
    if (error instanceof Error && !("code" in error)) return { ok: false, error: error.message };
    console.error("grabberX: a change under Storage failed.", error);
    return { ok: false, error: otherwise };
  }
}

/** Clears one kind of thing grabberX can make or fetch again. */
export async function clearStorageAction(id: string): Promise<ActionResult<null>> {
  const known = PC_CLEARABLE.find((item) => item === id);
  if (!known) return { ok: false, error: "That can't be cleared." };
  return answer(() => clearStorage(known), "That couldn't be cleared. Try again.");
}

export async function setStorageLimitAction(id: string, limitMB: number): Promise<ActionResult<null>> {
  const known = PC_LIMITED.find((item) => item === id);
  if (!known) return { ok: false, error: "That has no limit." };
  return answer(() => setStorageLimit(known, limitMB), "The limit couldn't be saved. Try again.");
}
