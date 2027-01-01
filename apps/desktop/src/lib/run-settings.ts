import { workerCount } from "@grabberx/shared/lib/command";
import { LAYOUT_LABELS } from "@grabberx/shared/lib/form-helpers";
import { MEDIA_WORDS } from "@grabberx/shared/lib/update-take";
import { folderNameFor, siteDef } from "@grabberx/shared/lib/sites";
import type { Run } from "@grabberx/shared/lib/spec";
import { contentText } from "@grabberx/shared/lib/stories";
import { cutoffOf, cutoffSiteOf, isDateCutoff } from "@grabberx/shared/lib/twitter-id";

const IMAGE_SIZE_LABELS = { orig: "Original", large: "Large", medium: "Medium" } as const;
const BROWSER_LABELS = { firefox: "Firefox", chrome: "Chrome", edge: "Edge", none: "None" } as const;

type Row = [label: string, value: string | false | undefined];

/** The "Settings used" rows of a run, as the desktop and the phone run pages show them. A row without a value is left out. */
export function settingsRows(run: Run): Array<[string, string]> {
  const { spec } = run;
  const { advanced, layout, postId, dateFrom, dateTo } = spec;
  const { browser, profile } = advanced.cookies;
  const cutoff = cutoffOf(spec);
  const workers = workerCount(spec);
  const seconds = (value: number | undefined) => value !== undefined && `${value} s`;
  const count = (value: number | undefined) => value !== undefined && String(value);
  const yesNo = (value: boolean) => (value ? "Yes" : "No");
  const onOff = (value: boolean) => (value ? "On" : "Off");
  const skipped = advanced.abortAfterSkipped;

  const rows: Row[] = [
    ["Site", siteDef(spec.site).label],
    ["Account", spec.account],
    ["Post", postId && `https://x.com/${spec.account}/status/${postId}`],
    ["Folder", folderNameFor(spec)],
    ["Content", siteDef(spec.site).stories.length > 0 && contentText(spec)],
    ["Media", MEDIA_WORDS[spec.media]],
    ["Dates", dateFrom || dateTo ? `${dateFrom ?? "…"} → ${dateTo ?? "…"}` : "All time"],
    ["Layout", LAYOUT_LABELS[layout.kind]],
    ["Template", layout.kind === "custom" && layout.template.join("/")],
    ["Mode", spec.simulate && "Preview files (nothing written)"],
    ["Image size", IMAGE_SIZE_LABELS[advanced.imageSize]],
    ["Cookies", `${BROWSER_LABELS[browser]}${profile ? ` · ${profile}` : ""}`],
    ["Include retweets", yesNo(advanced.retweets)],
    ["Include replies", yesNo(advanced.replies)],
    ["Stop when caught up", skipped !== undefined ? `On · after ${skipped} skipped` : "Off"],
    [
      "Only posts after",
      cutoff && (isDateCutoff(cutoffSiteOf(spec)) ? new Date(Number(cutoff) * 1000).toISOString().slice(0, 10) : cutoff),
    ],
    ["Only the newest files", count(advanced.range)],
    ["Parallel downloads", workers > 1 && `${workers} at once`],
    ["Wait between pages", seconds(advanced.sleepRequest)],
    ["Wait between files", seconds(advanced.sleep)],
    ["Wait after a rate limit", seconds(advanced.sleep429)],
    ["Retries", count(advanced.retries)],
    ["Bandwidth cap", advanced.limitRate],
    ["Min file size", advanced.filesizeMin],
    ["Max file size", advanced.filesizeMax],
    ["Save metadata", onOff(advanced.writeMetadata)],
    ["Overwrite existing files", onOff(advanced.noSkip)],
    ["Proxy", advanced.proxy],
  ];
  return rows.filter((row): row is [string, string] => Boolean(row[1]));
}
