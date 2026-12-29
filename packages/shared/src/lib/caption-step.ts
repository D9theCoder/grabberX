import type { SiteId, Step } from "./spec";

/**
 * What a download notes down of each post for grabberX itself: a line of JSON for every file it saves or has already, in
 * a file of its own. Nothing is written beside the media, and the user's commands stay as they are shown.
 */

/** The fields `postMetadataOf` reads. One a site doesn't have is null. */
const FIELDS = [
  "category", "content", "description", "caption", "desc", "text", "title", "selftext", "date", "createdAt", "create_date",
  "created_at", "post_url", "author", "user", "tweet_id", "id", "permalink", "post_id",
] as const;

export const CAPTION_NOTES = ".jsonl";
const PATH = "gx_path";

/** `{{` and `}}` are a brace of the text, and `!j` writes a value as JSON. */
const LINE = `{{"${PATH}": {gx.realpath!j}, ${FIELDS.map((field) => `"${field}": {${field}!j}`).join(", ")}}}`;

/** The step with its notes in `<dir>/<name>.jsonl`. Each worker gets its own file: two writing into one would mix lines. */
export function captionStep(step: Step, dir: string, name: string): Step {
  const noting = (argv: string[], file: string): string[] => {
    const notes = {
      name: "metadata",
      // The first comes with a new file, once its last name is known; the other with one that is here already.
      event: ["prepare-after", "skip"],
      mode: "custom",
      open: "a",
      // A list ends each line; a plain text would not.
      "content-format": [LINE],
      "base-directory": dir,
      directory: ".",
      filename: `${file}${CAPTION_NOTES}`,
    };
    return [
      ...argv.slice(0, -1),
      "-o", "extractor.path-metadata=gx",
      // Named, so it comes on top of what the user's own gallery-dl settings do with a post.
      "-o", `postprocessor.gx-captions=${JSON.stringify(notes)}`,
      "-P", "gx-captions",
      argv.at(-1)!,
    ];
  };
  const { workers } = step;
  return { ...step, argv: noting(step.argv, name), ...(workers ? { workers: workers.map((argv, index) => noting(argv, `${name}.w${index + 1}`)) } : {}) };
}

/** gallery-dl's name for a site, where it isn't grabberX's. */
const SITE_OF_CATEGORY: Partial<Record<string, SiteId>> = { twitter: "x", instagram: "instagram", tiktok: "tiktok", pixiv: "pixiv", bluesky: "bluesky", reddit: "reddit" };

export interface CaptionNote {
  /** The file on this PC, as gallery-dl writes it. */
  file: string;
  /** The site whose file names it has. "url" for a page that isn't one of the known sites. */
  site: SiteId;
}

/** Whose file a line speaks of, or null for a line cut off by a stop. The rest of it is read as any metadata file. */
export function readCaptionNote(line: string): CaptionNote | null {
  let data: unknown;
  try {
    data = JSON.parse(line);
  } catch {
    return null;
  }
  if (typeof data !== "object" || data === null) return null;
  const { [PATH]: path, category } = data as Record<string, unknown>;
  if (typeof path !== "string" || path === "") return null;
  return { file: path.replace(/^\\\\\?\\(UNC\\)?/, (_, unc?: string) => (unc ? "\\\\" : "")), site: (typeof category === "string" && SITE_OF_CATEGORY[category.toLowerCase()]) || "url" };
}
