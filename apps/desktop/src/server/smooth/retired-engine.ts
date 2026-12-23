import "server-only";
import { readdir, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import { gatherHome } from "@/server/store";

/** What the setup of RIFE and EMA-VFI put in its folder. Anything else there isn't grabberX's to delete. */
const PARTS = ["cache", "code", "engines", "models", "python", "uv", "ready.json", "uv.zip"];

/** Frees the gigabytes the retired AI engine took (ADR-24). Its saved videos are kept elsewhere and stay. */
export async function removeRetiredEngine(): Promise<void> {
  const dir = join(/*turbopackIgnore: true*/ gatherHome(), "ai");
  const names = await readdir(/*turbopackIgnore: true*/ dir).catch(() => null);
  // `uv` and `python` are there from the first minute of a setup, finished or not.
  if (!names?.includes("uv") && !names?.includes("python")) return;
  for (const name of PARTS) await rm(join(/*turbopackIgnore: true*/ dir, name), { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  await rmdir(/*turbopackIgnore: true*/ dir).catch(() => {});
}
