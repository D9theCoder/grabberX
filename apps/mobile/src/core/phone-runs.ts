/** The phone's own downloads, as History, the run page and the Download screen show runs. */
import { formatBytes, formatRelative } from "@grabberx/shared/lib/format";
import { pickErrorKind } from "@grabberx/shared/lib/error-kind";
import type { MobileRunSummary } from "@grabberx/shared/lib/mobile-downloads";
import { classifyError, needsBrowser } from "@grabberx/shared/lib/parse-line";
import { siteDef } from "@grabberx/shared/lib/sites";
import { CONTENT_LABELS, storiesOf, takesPosts } from "@grabberx/shared/lib/stories";
import type { PhoneJob, PhoneState } from "../../modules/phone-downloads";
import { AUTO_RUN } from "./away-schedule";
import { counted } from "./look";

const PHONE_RUN = "phone-";
/** Whether a run's id is one this phone gave, and not the PC. */
export const isPhoneRun = (id: string) => id.startsWith(PHONE_RUN);

const iso = (at: number) => (at > 0 ? new Date(at).toISOString() : undefined);

/** Whether a page may give more in a browser window than it gave the download: past a check, or once its scripts ran. */
export const wantsBrowser = (job: PhoneJob): boolean =>
  job.status === "failed" && job.spec.site === "url" && (job.reason ?? "").split("\n").some(needsBrowser);

/** In the words of `Downloads.kt`: what the failed files said may sound like something wrong with the whole account. */
const MISSING_FILES = "Everything else is here, but some files couldn't be downloaded.";

function failureOf(job: PhoneJob): string {
  const { label } = siteDef(job.spec.site);
  const site = job.spec.site === "url" ? "The site" : label;
  if (job.reason === "diskFull") return "This phone is almost full. Free up some space, then run it again.";
  const lines = (job.reason ?? "").split("\n").filter(Boolean);
  if (lines[0]?.includes(MISSING_FILES)) return `${MISSING_FILES} Later updates try them again.`;
  if (lines.some((line) => line.includes("ChallengeError"))) return "This site checks for a real person. Press Open the site, and pass the check there.";
  if (lines.some((line) => line.includes("A browser has to"))) return "This page has a video player. Press Open the site to get its video.";
  switch (pickErrorKind(new Set(lines.flatMap((line) => classifyError(line) ?? [])))) {
    case "auth":
      return `${site} asked for a login. Sign in again in Settings → Downloads, then run it again.`;
    case "notFound":
      return "This account doesn't exist or its posts are protected.";
    case "otherAccount":
      return `@${job.spec.account} now belongs to another account, so nothing was added to this album. If the account has a new username, set it in the Library with Set account.`;
    case "rateLimit":
      return `${site} is limiting requests. Wait about 15 minutes, then run it again.`;
    case "diskFull":
      return "This phone is almost full. Free up some space, then run it again.";
    case "unsupported":
      return "No photos or videos were found on this page. Press Open the site: a browser may show more of it.";
    default:
      return lines[0]?.replace(/^\[[^\]]+\]\[error\] ?/, "") ?? "The download failed. The log may say why.";
  }
}

const storyNames = (job: PhoneJob) => storiesOf(job.spec).map((kind) => CONTENT_LABELS[kind].toLowerCase()).join(" and ");

export function outcomeOf(job: PhoneJob): { tone: "info" | "danger"; text: string } | null {
  if (job.status === "failed") return { tone: "danger", text: failureOf(job) };
  if (job.status === "stopped") return { tone: "info", text: "Stopped. The files it saved are kept." };
  if (job.status !== "done") return null;
  // Only a run whose stories couldn't be read, or not all of them, ends well with a reason.
  if (job.reason) {
    const what = takesPosts(job.spec) ? `The posts are up to date, but not the ${storyNames(job)}.` : `Not all ${storyNames(job)} could be read.`;
    return { tone: "danger", text: `${what} ${failureOf(job)}` };
  }
  if (job.saved === 0 && !job.spec.simulate) {
    return { tone: "info", text: takesPosts(job.spec) ? "Up to date. Nothing new since the last download." : `No new ${storyNames(job)}. The account may have none right now.` };
  }
  return job.synced || job.spec.simulate ? null : { tone: "info", text: "Saved on this phone. It goes to your PC when it's in reach." };
}

/** `jobs` newest first, as the phone keeps them; one that waits says what for. `cleared` left History (`cleared-runs.ts`). */
export function phoneRuns({ jobs: all, hold }: Pick<PhoneState, "jobs" | "hold">, cleared: readonly string[] = []): MobileRunSummary[] {
  const jobs = all.filter(({ id }) => !cleared.includes(id));
  const line = jobs.filter((job) => job.status === "queued").reverse();
  const running = jobs.some((job) => job.status === "running" || job.status === "stopping");
  return jobs.map((job) => {
    const position = line.indexOf(job);
    return {
      id: job.id,
      account: job.folder,
      site: job.spec.site,
      postId: job.spec.postId,
      media: job.spec.media,
      ...(job.spec.content ? { content: job.spec.content } : {}),
      status: job.status,
      stepIndex: job.step,
      steps: job.steps,
      counts: { saved: job.saved, skipped: job.skipped, failed: job.failed },
      position: position + 1,
      hold: hold && ((job.status === "queued" && position === 0 && !running) || job.status === "running") ? hold : undefined,
      remote: false,
      simulate: job.spec.simulate || undefined,
      scheduled: job.id.startsWith(AUTO_RUN) || undefined,
      startedAt: iso(job.startedAt),
      endedAt: iso(job.endedAt),
      errorMessage: outcomeOf(job)?.text,
    };
  });
}

const keyOf = (run: MobileRunSummary) => `${run.account.toLowerCase()}|${run.startedAt ?? run.id}`;
/** A run that hasn't started or ended belongs at the top, with what is going on now. */
const timeOf = (run: MobileRunSummary) => (run.endedAt ? Date.parse(run.endedAt) : Infinity);

/**
 * The PC's runs and the phone's as one list, newest first. A run the phone has sent is the PC's from the moment it has
 * every file, the phone's until then: one that was cleared on the PC must not come back as the phone's. `pcRuns` is
 * undefined while the PC hasn't said what it has.
 */
export function mergeRuns(pcRuns: readonly MobileRunSummary[] | undefined, own: readonly MobileRunSummary[], jobs: readonly PhoneJob[]): MobileRunSummary[] {
  const synced = new Set(jobs.filter((job) => job.synced).map((job) => job.id));
  const pc = pcRuns ?? [];
  const mine = own.filter((run) => !pcRuns || !synced.has(run.id));
  const replaced = new Set(mine.map(keyOf));
  const rest = pc.filter((run) => !replaced.has(keyOf(run)));
  const merged: MobileRunSummary[] = [];
  let at = 0;
  for (const run of rest) {
    while (at < mine.length && timeOf(mine[at]!) >= timeOf(run)) merged.push(mine[at++]!);
    merged.push(run);
  }
  return [...merged, ...mine.slice(at)];
}

/** What Settings says about the phone's files and the PC. */
export function syncLine({ sync, files }: Pick<PhoneState, "sync" | "files">, now: number): { text: string; danger: boolean } {
  const waiting = sync.waiting > 0 ? `${counted(sync.waiting, "file")} (${formatBytes(sync.waitingBytes)}) not on your PC yet.` : null;
  const say = (text: string, danger = false) => ({ text: waiting ? `${waiting} ${text}` : text, danger });
  if (sync.running) return say(waiting ? "Sending…" : "Checking with your PC…");
  switch (sync.problem) {
    case null:
      break;
    case "unreachable":
    case "unpaired":
      return say(waiting ? "They go when it's in reach." : "Your PC can't be reached now.");
    case "old":
      return say("Update grabberX on the PC to sync with this phone.", true);
    case "forbidden":
      return say("On the PC, in Settings → Phones, turn on \"Can start downloads\" for this phone.", true);
    case "full":
      return say("Your PC's disk is almost full.", true);
    case "failed":
      return say("The last sync failed. Try again.", true);
    default:
      return say(sync.problem);
  }
  if (waiting) return say("");
  const at = sync.at > 0 ? `, checked ${formatRelative(new Date(sync.at).toISOString(), new Date(now))}` : "";
  return { text: files > 0 ? `Your PC has every file${at}.` : `Nothing to send${at}.`, danger: false };
}
