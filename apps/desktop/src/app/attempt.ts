import "server-only";
import type { ActionResult } from "@grabberx/shared/lib/spec";

/** A Server Action's body: what it throws is logged and answered in plain words, never thrown at the page. */
export async function attempt<T>(
  fallback: string,
  work: () => Promise<ActionResult<T>>,
  explain: (error: unknown) => string = () => fallback,
): Promise<ActionResult<T>> {
  try {
    return await work();
  } catch (error) {
    console.error(`grabberX: ${fallback}`, error);
    return { ok: false, error: explain(error) };
  }
}

export const succeed = <T>(data: T): ActionResult<T> => ({ ok: true, data });
export const refuse = (error: string): { ok: false; error: string } => ({ ok: false, error });
