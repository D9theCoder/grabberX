import { z } from "zod";
import { ACCOUNT_ID } from "./account-id";
import { AT_ONCE_MAX } from "./at-once";
import { POST_ID } from "./links";
import { CONTENT, SITE_IDS, X_DEFAULTS } from "./spec";
import type { ActionResult, JobSpec } from "./spec";
import { FOLDER_PATTERN, siteDef, validateAccount } from "./sites";
import { choiceOf, contentOf, withUpdateContent } from "./stories";
import { cutoffSiteOf, isDateCutoff } from "./twitter-id";

/** A placeholder: {token}, {token[sub]} or {token:%fmt}. */
const TOKEN_SHAPE = String.raw`\{([A-Za-z0-9_]+)(?:\[[A-Za-z0-9_]+\])?(?::[A-Za-z0-9_%.:-]+)?\}`;
const TOKEN = new RegExp(TOKEN_SHAPE, "g");
const SEGMENT_SHAPE = new RegExp(`^(?:[A-Za-z0-9_ .-]|${TOKEN_SHAPE})*$`);

/** gallery-dl keywords for X (`gallery-dl -K`) plus the generic ones every site has. */
const ALLOWED_TOKENS = new Set(
  [
    "author category content count date date_original description duration extension filename id lang media_id name",
    "num post_id quote_by quote_id quoted_id reply_id reply_to retweet_id source source_id subcategory tags title",
    "tweet_id type user view_count width height",
  ].join(" ").split(" "),
);

function isRealDate(value: string): boolean {
  const [year, month, day] = value.split("-").map(Number) as [number, number, number];
  const time = Date.UTC(year, month - 1, day);
  return !Number.isNaN(time) && new Date(time).toISOString().startsWith(value);
}

export const isoDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use dates like 2025-10-31.")
  .refine(isRealDate, "That date doesn't exist.")
  // --date-before gets the day after "To"; the next day of 9999-12-31 is not a four-digit year.
  .refine((value) => !value.startsWith("9999-"), "Use a date before the year 9999.");

const folderName = z
  .string()
  .refine((value) => FOLDER_PATTERN.test(value), "Use 1–64 letters, numbers, dots, dashes or _ for the folder name.")
  .refine((value) => !value.endsWith("."), "Folder names can't end with a dot.");

const seconds = z.number().refine((value) => value >= 0 && value <= 600, "Use 0 to 600 seconds.");
const whole = (min: number, max: number, message: string) =>
  z.number().refine((value) => Number.isInteger(value) && value >= min && value <= max, message);
const sizeValue = z.string().regex(/^\d+(\.\d+)?[kKmMgG]?$/, "Use a size like 200k or 5M.");
const digits = (message: string) => z.string().regex(POST_ID, message).optional();

/**
 * A proxy address has no path, query or fragment. A password holding an unescaped / ? or # reads as one of those,
 * and the part after it would then escape the masking of secrets in History.
 */
function isProxyUrl(value: string): boolean {
  if (!/^(https?|socks5h?|socks4a?):\/\/\S+$/i.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.hostname !== "" && (url.pathname === "" || url.pathname === "/") && url.search === "" && url.hash === "";
}

const SIZE_UNITS: Record<string, number> = { k: 1024, m: 1024 ** 2, g: 1024 ** 3 };
const bytesOf = (size: string) => parseFloat(size) * (SIZE_UNITS[size.slice(-1).toLowerCase()] ?? 1);

function segmentProblem(value: string): string | null {
  if (value.length === 0) return "A folder segment can't be empty.";
  if (value.length > 120) return "Folder segments can be at most 120 characters.";
  if (!SEGMENT_SHAPE.test(value)) {
    return "Use letters, numbers, spaces, . - _ and {tokens} in folder segments, and no / or \\.";
  }
  if (value.includes("..")) return "A folder segment can't contain ..";
  const unknown = [...value.matchAll(TOKEN)].find((match) => !ALLOWED_TOKENS.has(match[1]!));
  return unknown ? `{${unknown[1]}} can't be used in a folder segment.` : null;
}

const segment = z.string().superRefine((value, ctx) => {
  const message = segmentProblem(value);
  if (message) ctx.addIssue({ code: "custom", message });
});

const layout = z.discriminatedUnion(
  "kind",
  [
    z.strictObject({ kind: z.literal(["byType", "byTypeYear", "byMonth", "flat"]) }),
    z.strictObject({
      kind: z.literal("custom"),
      template: z.array(segment).refine((parts) => parts.length >= 1 && parts.length <= 6, "Use 1 to 6 folder segments."),
    }),
  ],
  "Pick a folder layout.",
);

export const advancedSchema = z.strictObject({
  imageSize: z.enum(["orig", "large", "medium"], "Pick an image size.").default("orig"),
  sleepRequest: seconds.optional(),
  sleep: seconds.optional(),
  sleep429: seconds.optional(),
  retries: whole(0, 20, "Use 0 to 20 retries.").optional(),
  limitRate: sizeValue.optional(),
  filesizeMin: sizeValue.optional(),
  filesizeMax: sizeValue.optional(),
  abortAfterSkipped: whole(1, 1000, "Use 1 to 1000 files.").optional(),
  /** Stop once posts reach or pass this post id (the newest already stored). */
  sincePostId: digits("Post id must be digits."),
  /** The same cutoff as a Unix time in seconds, for the sites whose archive holds no post id. */
  sinceTime: digits("The cutoff time must be digits."),
  range: whole(1, 100_000, "Use 1 to 100000 files.").optional(),
  /** gallery-dl processes per step; absent means one. Only honoured where `parallelBlock` allows it. */
  parallel: whole(1, AT_ONCE_MAX, `Use 1 to ${AT_ONCE_MAX} downloads at once.`).optional(),
  retweets: z.boolean().default(X_DEFAULTS.retweets),
  replies: z.boolean().default(X_DEFAULTS.replies),
  writeMetadata: z.boolean().default(false),
  noSkip: z.boolean().default(false),
  cookies: z
    .strictObject({
      browser: z.enum(["firefox", "chrome", "edge", "none"], "Pick a browser."),
      profile: z
        .string()
        .regex(/^[A-Za-z0-9 ._-]{0,64}$/, "Profile names use letters, numbers, spaces, dots, - or _.")
        .optional(),
    })
    .default({ browser: "firefox" }),
  proxy: z
    .string()
    .refine(isProxyUrl, "Use a proxy URL like http://127.0.0.1:8080. In a password, write / ? # as %2F %3F %23.")
    .optional(),
});

export const jobSpecSchema = z.strictObject({
  site: z.enum(SITE_IDS, "Pick a site."),
  /** Normalized handle, or the full URL when site is "url". */
  account: z.string().max(2048, "That account is too long."),
  /** The site's own number for the account, once a run has seen it (account-id.ts). */
  accountId: z.string().regex(ACCOUNT_ID, "That account number isn't valid.").optional(),
  /** X status id when downloading a single post instead of the whole account. */
  postId: digits("Post id must be digits."),
  /** Overrides the <acct> folder name (reserved names, renames). */
  folder: folderName.optional(),
  media: z.enum(["images", "videos", "all"], "Choose photos, videos or both."),
  /** Absent: only the posts. */
  content: z.array(z.enum(CONTENT, "Pick posts, stories or highlights.")).min(1, "Turn on posts or stories.").max(CONTENT.length).optional(),
  /** Only on an update that the setting for stories changed: what the person chose for the account. */
  ownContent: z.array(z.enum(CONTENT)).max(CONTENT.length).optional(),
  /** Only on an update asked to take other files once: the files the account takes otherwise. */
  ownMedia: z.enum(["images", "videos", "all"]).optional(),
  /** ISO yyyy-mm-dd */
  dateFrom: isoDateSchema.optional(),
  dateTo: isoDateSchema.optional(),
  layout,
  /** "Preview files": runs gallery-dl --simulate. */
  simulate: z.boolean(),
  advanced: advancedSchema,
});

const ISSUE_MESSAGES: Partial<Record<string, string>> = {
  unrecognized_keys: "Unknown setting.",
  invalid_type: "Some settings are missing or invalid.",
  invalid_union: "Pick a folder layout.",
};

/** Validates untrusted input (a Server Action argument) into a JobSpec. */
export function parseJobSpec(input: unknown): ActionResult<JobSpec> {
  const fail = (error: string) => ({ ok: false as const, error });
  const parsed = jobSpecSchema.safeParse(input);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return fail(issue ? (ISSUE_MESSAGES[issue.code] ?? issue.message) : "That run doesn't look right.");
  }

  const { site, account, postId, dateFrom, dateTo } = parsed.data;
  if (postId !== undefined && site !== "x") return fail("Single-post downloads only support X.");
  const normalized = validateAccount(site, account);
  if (!normalized.ok) return fail(normalized.message);
  const content = contentOf(parsed.data);
  const stories = content.filter((kind) => kind !== "posts");
  if (stories.some((kind) => !siteDef(site).stories.includes(kind))) return fail(`${siteDef(site).label} has no ${stories.join(" or ")} grabberX can download.`);
  if (postId !== undefined && stories.length > 0) return fail("Single-post downloads can't take stories.");
  if (dateFrom && dateTo && dateFrom > dateTo) return fail("Start date is after end date.");

  const advanced = { ...parsed.data.advanced };
  const { filesizeMin, filesizeMax } = advanced;
  if (filesizeMin && filesizeMax && bytesOf(filesizeMin) > bytesOf(filesizeMax)) {
    return fail("The smallest file size is above the largest.");
  }
  // Records written before `sinceTime` existed keep a date site's time in `sincePostId`.
  if (advanced.sincePostId && isDateCutoff(cutoffSiteOf({ site, account: normalized.account }))) {
    advanced.sinceTime ??= advanced.sincePostId;
    delete advanced.sincePostId;
  }

  const choice = postId === undefined ? choiceOf(parsed.data).filter((kind) => kind === "posts" || siteDef(site).stories.includes(kind)) : content;
  return { ok: true, data: withUpdateContent({ ...parsed.data, account: normalized.account, advanced }, content, choice) };
}
