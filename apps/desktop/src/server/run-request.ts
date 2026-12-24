import "server-only";
import { z } from "zod";
import { parallelBlock } from "@grabberx/shared/lib/command";
import { folderNameFor, validateAccount } from "@grabberx/shared/lib/sites";
import { SITE_IDS } from "@grabberx/shared/lib/spec";
import type { JobSpec } from "@grabberx/shared/lib/spec";
import { parseJobSpec } from "@grabberx/shared/lib/spec-schema";
import { modernSpec, newTikTokSpec } from "@grabberx/shared/lib/tiktok";
import { resolveFolderLayout } from "@/server/library";
import { knownNumber, resolveDownloadFolder } from "@/server/folder-site";
import { openInput } from "@/server/open-link";
import { isReserved, isValidFolderName } from "@/server/paths";
import { getSettings, listRuns } from "@/server/store";

export const accountHintInput = z.object({
  site: z.enum(SITE_IDS),
  account: z.string().max(2048),
  folder: z.string().max(64).optional(),
});

export function folderProblem(folder: string): string | null {
  if (!isValidFolderName(folder)) {
    return "Folder names can use letters, numbers, dots, dashes and underscores, up to 64 characters.";
  }
  if (isReserved(folder)) {
    return `"${folder}" is used by the app itself. Choose a different folder name in Options → Folder name.`;
  }
  return null;
}

type PreparedRun = { ok: true; spec: JobSpec } | { ok: false; error: string };

// The desktop Run screen and a paired phone start runs through this one check, so a phone can never
// queue anything the desktop form would refuse.
export function prepareRunSpec(input: unknown): PreparedRun {
  return checked(input, modernSpec);
}

/** `ofTikTok` says which account and folder a pasted TikTok profile means. */
function checked(input: unknown, ofTikTok: (spec: JobSpec) => JobSpec): PreparedRun {
  const parsed = parseJobSpec(input);
  if (!parsed.ok) return { ok: false, error: parsed.error };

  const validated = validateAccount(parsed.data.site, parsed.data.account);
  if (!validated.ok) return { ok: false, error: validated.message };
  const spec = ofTikTok({ ...parsed.data, account: validated.account });

  let folder: string;
  try {
    folder = folderNameFor(spec);
  } catch {
    return {
      ok: false,
      error: "That account can't be used as a folder name. Pick one in Options → Folder name.",
    };
  }
  const problem = folderProblem(folder);
  if (problem) return { ok: false, error: problem };
  return { ok: true, spec };
}

/** A new run from the desktop or phone form: the PC decides the folder and layout, whatever the client sent. */
export async function prepareNewRunSpec(input: unknown): Promise<PreparedRun> {
  const opened = await openInput(input);
  if (!opened.ok) return opened;
  const prepared = checked(opened.spec, newTikTokSpec);
  if (!prepared.ok) return prepared;
  const [settings, runs] = await Promise.all([getSettings(), listRuns(Number.MAX_SAFE_INTEGER)]);
  const resolved = await resolveDownloadFolder(opened.whose ?? prepared.spec, settings.mediaRoot, runs);
  if (!resolved.ok) return { ok: false, error: resolved.error };
  const folder = resolved.folder;
  // So a username that someone else has by now is noticed before anything of theirs is saved in it.
  const accountId = await knownNumber(folder, prepared.spec);
  const spec: JobSpec = {
    ...prepared.spec,
    ...(folder !== folderNameFor(prepared.spec) ? { folder } : {}),
    layout: await resolveFolderLayout(folder),
    ...(accountId ? { accountId } : {}),
  };
  // The form judged parallel downloads by its own idea of the layout; History must not claim a blocked count.
  if (parallelBlock(spec) !== null) {
    const advanced = { ...spec.advanced };
    delete advanced.parallel;
    spec.advanced = advanced;
  }
  return { ok: true, spec };
}
