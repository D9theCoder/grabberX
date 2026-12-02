import { z } from "zod";
import { endMessage } from "@/lib/run-copy";
import { folderNameFor } from "@/lib/sites";
import type { Counts, Media, Run, RunProgress, RunStatus, SiteId, Step } from "@/lib/spec";

export type DownloadKind = "image" | "video" | "both";

export const remoteDownloadRequestSchema = z.discriminatedUnion("mode", [
  z.strictObject({
    mode: z.literal("account"),
    site: z.enum(["x", "instagram", "bluesky", "pixiv", "reddit"]).optional(),
    account: z.string().trim().min(1, "Enter an account.").max(2048, "That handle is too long."),
    kind: z.enum(["image", "video", "both"], "Choose image, video, or both."),
  }),
  z.strictObject({
    mode: z.literal("link"),
    url: z.string().trim().min(1, "Paste a link.").max(2048, "That link is too long."),
    kind: z.enum(["image", "video", "both"], "Choose image, video, or both."),
  }),
  z.strictObject({
    mode: z.literal("post"),
    url: z.string().trim().min(1, "Paste a post link.").max(2048, "That link is too long."),
  }),
  // The same JobSpec the desktop Run form sends; the server checks it exactly like the desktop's startRun.
  z.strictObject({
    mode: z.literal("run"),
    spec: z.unknown(),
  }),
]);

export type RemoteDownloadRequest = z.infer<typeof remoteDownloadRequestSchema>;

export const remoteStopRequestSchema = z.strictObject({
  runId: z.string().trim().min(1, "Choose a run.").max(160, "That run doesn't exist."),
});

export interface MobileRunSummary {
  id: string;
  account: string;
  site: SiteId;
  postId?: string;
  media: Media;
  status: RunStatus;
  step?: Step["label"];
  stepIndex: number;
  steps: number;
  counts: Counts;
  progress?: RunProgress;
  position: number;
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

export const KIND_TO_MEDIA: Record<DownloadKind, Media> = {
  image: "images",
  video: "videos",
  both: "all",
};

/** What a phone shows of a run: no command line, no paths, no cookies. */
export function summarizeMobileRun(run: Run, position: number): MobileRunSummary {
  const outcome = endMessage(run, "gallery-dl");
  const step = run.steps[run.stepIndex]?.label;
  return {
    id: run.id,
    account: folderNameFor(run.spec),
    site: run.spec.site,
    ...(run.spec.postId ? { postId: run.spec.postId } : {}),
    media: run.spec.media,
    status: run.status,
    ...(step ? { step } : {}),
    stepIndex: run.stepIndex,
    steps: run.steps.length,
    counts: { ...run.counts },
    ...(run.progress ? { progress: { ...run.progress } } : {}),
    position: run.status === "queued" ? position : 0,
    remote: run.remote === true,
    ...(run.spec.simulate ? { simulate: true } : {}),
    ...(run.scheduled ? { scheduled: true } : {}),
    ...(run.startedAt ? { startedAt: run.startedAt } : {}),
    ...(run.endedAt ? { endedAt: run.endedAt } : {}),
    ...(outcome ? { errorMessage: outcome.text } : {}),
  };
}
