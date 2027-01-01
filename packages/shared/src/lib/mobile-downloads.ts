import { z } from "zod";
import { endMessage } from "./run-copy";
import { folderNameFor } from "./sites";
import { SITE_IDS } from "./spec";
import type { Content, Counts, Media, Run, RunProgress, RunStatus, SiteId, Step } from "./spec";

const kind = z.enum(["image", "video", "both"], "Choose photos, videos or both.");
const pasted = (missing: string, tooLong = "That link is too long.") =>
  z.string().trim().min(1, missing).max(2048, tooLong);

export const remoteDownloadRequestSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("account"),
    site: z.enum(SITE_IDS).exclude(["url"]).optional(),
    account: pasted("Enter an account.", "That account name is too long."),
    kind,
  }),
  z.strictObject({ mode: z.literal("link"), url: pasted("Paste a link."), kind }),
  z.strictObject({ mode: z.literal("post"), url: pasted("Paste a post link.") }),
  // The same JobSpec the desktop Run form sends; the server checks it exactly like the desktop's startRun.
  z.strictObject({ mode: z.literal("run"), spec: z.unknown() }),
]);

export const remoteStopRequestSchema = z.strictObject({
  runId: z.string().trim().min(1, "Choose a run.").max(160, "That run doesn't exist."),
});

export interface MobileRunSummary {
  id: string;
  account: string;
  site: SiteId;
  postId?: string;
  media: Media;
  /** Absent for a download of posts alone. */
  content?: Content[];
  status: RunStatus;
  step?: Step["label"];
  stepIndex: number;
  steps: number;
  counts: Counts;
  progress?: RunProgress;
  position: number;
  /** Why a queued run waits, when it is not just for its turn. Absent from an older PC. */
  hold?: string;
  remote: boolean;
  /** A "Preview files" run, which wrote nothing. */
  simulate?: boolean;
  /** Started by the schedule on the PC. */
  scheduled?: boolean;
  startedAt?: string;
  endedAt?: string;
  errorMessage?: string;
}

export interface MobileDownloadsResponse {
  ok: true;
  canDownload: boolean;
  runs: MobileRunSummary[];
}

export const KIND_TO_MEDIA: Record<z.infer<typeof kind>, Media> = { image: "images", video: "videos", both: "all" };

/** What a phone shows of a run: no command line, no paths, no cookies. Unset fields drop out of the JSON. */
export function summarizeMobileRun(run: Run, position: number, hold?: string): MobileRunSummary {
  return {
    id: run.id,
    account: folderNameFor(run.spec),
    site: run.spec.site,
    postId: run.spec.postId,
    media: run.spec.media,
    content: run.spec.content,
    status: run.status,
    step: run.steps[run.stepIndex]?.label,
    stepIndex: run.stepIndex,
    steps: run.steps.length,
    counts: { ...run.counts },
    progress: run.progress && { ...run.progress },
    position: run.status === "queued" ? position : 0,
    hold,
    remote: run.remote === true,
    simulate: run.spec.simulate || undefined,
    scheduled: run.scheduled || undefined,
    startedAt: run.startedAt,
    endedAt: run.endedAt,
    errorMessage: endMessage(run, "gallery-dl")?.text,
  };
}
