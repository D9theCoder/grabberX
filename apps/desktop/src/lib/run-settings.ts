import { workerCount } from "@grabberx/shared/lib/command";
import { LAYOUT_LABELS, MEDIA_LABELS } from "@grabberx/shared/lib/form-helpers";
import { folderNameFor, siteDef } from "@grabberx/shared/lib/sites";
import type { Run } from "@grabberx/shared/lib/spec";
import { cutoffOf, cutoffSiteOf, isDateCutoff } from "@grabberx/shared/lib/twitter-id";

const IMAGE_SIZE_LABELS = { orig: "Original", large: "Large", medium: "Medium" } as const;
const BROWSER_LABELS = { firefox: "Firefox", chrome: "Chrome", edge: "Edge", none: "None" } as const;

/** The "Settings used" rows of a run, as the desktop and the phone run pages show them. */
export function settingsRows(run: Run): Array<[string, string]> {
  const { spec } = run;
  const advanced = spec.advanced;
  const rows: Array<[string, string]> = [
    ["Site", siteDef(spec.site).label],
    ["Account", spec.account],
    ...(spec.postId ? [["Post", `https://x.com/${spec.account}/status/${spec.postId}`] satisfies [string, string]] : []),
    ["Folder", folderNameFor(spec)],
    ["Media", MEDIA_LABELS[spec.media]],
    ["Dates", spec.dateFrom || spec.dateTo ? `${spec.dateFrom ?? "…"} → ${spec.dateTo ?? "…"}` : "All time"],
    ["Layout", LAYOUT_LABELS[spec.layout.kind]],
  ];
  if (spec.layout.kind === "custom") rows.push(["Template", spec.layout.template.join("/")]);
  if (spec.simulate) rows.push(["Mode", "Preview files (nothing written)"]);

  rows.push(
    ["Image size", IMAGE_SIZE_LABELS[advanced.imageSize]],
    ["Cookies", `${BROWSER_LABELS[advanced.cookies.browser]}${advanced.cookies.profile ? ` · ${advanced.cookies.profile}` : ""}`],
    ["Include retweets", advanced.retweets ? "Yes" : "No"],
    ["Include replies", advanced.replies ? "Yes" : "No"],
    [
      "Stop when caught up",
      advanced.abortAfterSkipped !== undefined ? `On · after ${advanced.abortAfterSkipped} skipped` : "Off",
    ],
  );
  const cutoff = cutoffOf(spec);
  if (cutoff) {
    const after = isDateCutoff(cutoffSiteOf(spec))
      ? new Date(Number(cutoff) * 1000).toISOString().slice(0, 10)
      : cutoff;
    rows.push(["Only posts after", after]);
  }
  if (advanced.range !== undefined) rows.push(["Only the newest files", String(advanced.range)]);
  const workers = workerCount(spec);
  if (workers > 1) rows.push(["Parallel downloads", `${workers} at once`]);
  if (advanced.sleepRequest !== undefined) rows.push(["Wait between pages", `${advanced.sleepRequest} s`]);
  if (advanced.sleep !== undefined) rows.push(["Wait between files", `${advanced.sleep} s`]);
  if (advanced.sleep429 !== undefined) rows.push(["Wait after a rate limit", `${advanced.sleep429} s`]);
  if (advanced.retries !== undefined) rows.push(["Retries", String(advanced.retries)]);
  if (advanced.limitRate) rows.push(["Bandwidth cap", advanced.limitRate]);
  if (advanced.filesizeMin) rows.push(["Min file size", advanced.filesizeMin]);
  if (advanced.filesizeMax) rows.push(["Max file size", advanced.filesizeMax]);
  rows.push(
    ["Save metadata", advanced.writeMetadata ? "On" : "Off"],
    ["Overwrite existing files", advanced.noSkip ? "On" : "Off"],
  );
  if (advanced.proxy) rows.push(["Proxy", advanced.proxy]);
  return rows;
}
