import { formatCount } from "@grabberx/shared/lib/format";
import { siteDef } from "@grabberx/shared/lib/sites";
import type { RunStatus } from "@grabberx/shared/lib/spec";
import type { UpdateAccountData, UpdateAllResult } from "@/lib/update-spec";

export interface UpdateMessage {
  tone: "info" | "danger";
  text: string;
}

/** A reason for a folder that already has an active run. "already running" is harmless, not an error. */
export function activeSkipReason(status: RunStatus): string {
  return `already ${status}`;
}

const ACTIVE_SKIP_REASONS = new Set((["queued", "running", "stopping"] as const).map(activeSkipReason));

// The copy of the Library's update and move actions, here so tests can pin the wording.

export function updateAccountMessage(folder: string, data: UpdateAccountData): UpdateMessage {
  const assumed = data.assumedSite ? `Assumed ${siteDef(data.assumedSite).label} for ${folder}. ` : "";
  return { tone: "info", text: `${assumed}Update for ${folder} is queued. Follow it on the Download page.` };
}

export function moveAccountMessage(from: string, to: string): UpdateMessage {
  return { tone: "info", text: `Renamed ${from} to ${to}.` };
}

export function updateAllMessage({ started, assumed, skipped }: UpdateAllResult): UpdateMessage {
  const queued = started === 1 ? "1 update queued." : `${formatCount(started)} updates queued.`;
  const parts = [started === 0 ? "No updates queued." : queued];
  for (const site of new Set(assumed.map((entry) => entry.site))) {
    parts.push(`Assumed ${siteDef(site).label} for ${assumed.filter((entry) => entry.site === site).map((entry) => entry.folder).join(", ")}.`);
  }

  const active = skipped.filter((skip) => ACTIVE_SKIP_REASONS.has(skip.reason));
  if (active.length > 0) {
    parts.push(`Skipped: ${active.map((skip) => `${skip.folder} (${skip.reason})`).join(", ")}.`);
  }
  // "Already running" is normal; anything else is a refusal the user needs to read.
  const refused = skipped.filter((skip) => !ACTIVE_SKIP_REASONS.has(skip.reason));
  for (const skip of refused) parts.push(`Skipped ${skip.folder}: ${skip.reason}`);

  return { tone: refused.length > 0 ? "danger" : "info", text: parts.join(" ") };
}
