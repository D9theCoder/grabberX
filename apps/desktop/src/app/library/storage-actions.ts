"use server";

import { revalidatePath } from "next/cache";
import type { ActionResult } from "@grabberx/shared/lib/spec";
import { clearPhoneCopies } from "@/server/storage";

/** Deletes the copies prepared for phones. Answers the bytes freed. */
export async function clearPhoneCopiesAction(): Promise<ActionResult<number>> {
  try {
    const freed = await clearPhoneCopies();
    revalidatePath("/library");
    return { ok: true, data: freed };
  } catch (error) {
    console.error("grabberX: could not clear the phone copies.", error);
    return { ok: false, error: "The copies couldn't be cleared. Try again." };
  }
}
