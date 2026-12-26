import "server-only";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { readArchiveEvidence } from "@/server/archive";
import { rememberGaps } from "@/server/gallery-state";
import { listAccounts } from "@/server/library";
import { mapLimit } from "@/server/pool";
import { gatherHome, getSettings, readJson, writeJson } from "@/server/store";

const repairsFile = () => join(gatherHome(), "repairs.json");

/**
 * Until 1.2.26 the PC could use a gallery-dl whose updates never came to an X account's videos (`listsPhotosFirst`), and
 * nothing on record says which posts were passed over. So the next update of each X account reads it whole, once. The
 * files that are here are skipped as always.
 */
export async function lookForMissedVideos(now = new Date()): Promise<void> {
  const done = (await readJson(repairsFile())) as { xVideos?: unknown } | undefined;
  if (typeof done?.xVideos === "string") return;
  const { mediaRoot } = await getSettings();
  // A drive that isn't connected holds accounts all the same: asked again at the next start.
  if (!(await stat(mediaRoot).catch(() => null))?.isDirectory()) return;
  const at = now.toISOString();
  const accounts = await mapLimit(await listAccounts(), 8, async ({ folder }) => ({ folder, sites: (await readArchiveEvidence(mediaRoot, folder)).sites }));
  await rememberGaps(accounts.filter(({ sites }) => sites.includes("x")).map(({ folder }) => ({ folder, gap: { at } })));
  await writeJson(repairsFile(), { ...done, xVideos: at });
}
