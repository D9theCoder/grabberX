/** What an account's updates take: posts, stories, highlights, photos, videos, and how far back. Set per account in "Update settings". */
import { z } from "zod";
import { CONTENT } from "./spec";
import type { Content, JobSpec, Media, SiteId, StoryKind } from "./spec";
import { chosenContent, CONTENT_LABELS, contentChoices, takesPosts, withUpdateContent } from "./stories";
import { describeUpdateLimit, updateLimitSchema } from "./update-limits";
import type { UpdateLimit } from "./update-limits";

export interface UpdateTake {
  content: Content[];
  media: Media;
  /** How far back each update goes, automatic ones too. Left out: everything new. */
  limit?: UpdateLimit;
}

/** As it was set for the account, and when: a download the user starts later with other choices is the newer word. */
export interface SavedTake extends UpdateTake {
  at: number;
}

/** What an account's next update takes. */
export interface AccountTake extends UpdateTake {
  folder: string;
  site: SiteId;
}

export const MEDIA = ["all", "images", "videos"] as const satisfies readonly Media[];
export const MEDIA_LABELS: Record<Media, string> = { all: "All", images: "Photos", videos: "Videos" };
/** The one list of kinds for every picker in both apps, always in this order. */
export const MEDIA_OPTIONS = MEDIA.map((value) => ({ value, label: MEDIA_LABELS[value] }));
/** The kind in a sentence or a row, where "All" alone wouldn't say of what. */
export const MEDIA_WORDS: Record<Media, string> = { ...MEDIA_LABELS, all: "Photos and videos" };

/** Only what is to change, so several accounts with different choices keep the rest of theirs. */
export const takePatchSchema = z.strictObject({
  content: z.partialRecord(z.enum(CONTENT), z.boolean()).optional(),
  media: z.enum(MEDIA).optional(),
  /** How far back updates go from now on; null takes the limit away. */
  limit: updateLimitSchema.nullable().optional(),
  /** This update alone: the ones after it take what they took before. */
  once: z.boolean().optional(),
});
export type TakePatch = z.output<typeof takePatchSchema>;

/** Under stories and highlights, where they can be turned on. */
export const TAKE_HINTS: Record<StoryKind, string> = { stories: "The ones that are up at the time. Each is gone after a day.", highlights: "The stories kept on the profile." };

export const NOTHING_TAKEN = "Turn on posts, stories or highlights.";

const limitKey = (limit: UpdateLimit | undefined): string => (limit ? describeUpdateLimit(limit) : "");
export const isSameLimit = (a: UpdateLimit | undefined, b: UpdateLimit | undefined): boolean => limitKey(a) === limitKey(b);

export const isSameTake = (a: UpdateTake, b: UpdateTake): boolean => a.media === b.media && isSameLimit(a.limit, b.limit) && CONTENT.every((kind) => a.content.includes(kind) === b.content.includes(kind));

/** The change on top of what an account has, for what its site offers. Null when nothing would be left to take. */
export function patchedTake(site: SiteId, now: UpdateTake, patch: TakePatch): UpdateTake | null {
  const offered = contentChoices(site);
  const content = CONTENT.filter((kind) => offered.includes(kind) && (patch.content?.[kind] ?? now.content.includes(kind)));
  const limit = patch.limit === undefined ? now.limit : (patch.limit ?? undefined);
  return content.length === 0 ? null : { content, media: patch.media ?? now.media, ...(limit ? { limit } : {}) };
}

/**
 * An update's spec with the limit set for the account. Unlike a window asked for once (`applyUpdateLimit`), it keeps the
 * points where an update stops: every update has it, and must not read the whole window again each time.
 */
export function withLimitOf(spec: JobSpec, take: UpdateTake | undefined): JobSpec {
  const limit = take?.limit;
  if (!limit) return spec;
  if (limit.kind === "newest") return { ...spec, advanced: { ...spec.advanced, range: limit.files } };
  return { ...spec, ...(limit.from ? { dateFrom: limit.from } : {}), ...(limit.kind === "between" && limit.to ? { dateTo: limit.to } : {}) };
}

/** The limit a spec has. */
export function limitOf({ advanced, dateFrom, dateTo }: Pick<JobSpec, "advanced" | "dateFrom" | "dateTo">): UpdateLimit | undefined {
  if (typeof advanced.range === "number") return { kind: "newest", files: advanced.range };
  if (dateTo) return { kind: "between", ...(dateFrom ? { from: dateFrom } : {}), to: dateTo };
  return dateFrom ? { kind: "since", from: dateFrom } : undefined;
}

/** A spec that reaches as far back as it can. */
export function withoutLimit(spec: JobSpec): JobSpec {
  const { dateFrom: _from, dateTo: _to, ...rest } = spec;
  const { range: _range, ...advanced } = spec.advanced;
  return { ...rest, advanced };
}

/** A spec that takes this kind of files; `withLimitOf` adds how far back. `usual`: what the account takes otherwise, where this is for one time. */
export function withTake(spec: JobSpec, take: UpdateTake, usual: UpdateTake = take): JobSpec {
  const { ownMedia: _before, ...rest } = withUpdateContent(spec, take.content, usual.content);
  return { ...rest, media: take.media, ...(usual.media === take.media ? {} : { ownMedia: usual.media }) };
}

type HasTake = Pick<JobSpec, "content" | "ownContent" | "media" | "ownMedia">;
/** The kinds of files a run says the account takes, whatever it took itself. */
export const mediaChoiceOf = ({ media, ownMedia }: Pick<HasTake, "media" | "ownMedia">): Media => ownMedia ?? media;

/** What was set, with what the downloads since then (newest first) say. */
export function takeAfter(saved: UpdateTake, since: readonly HasTake[]): UpdateTake {
  if (since.length === 0) return saved;
  const posts = since.find(takesPosts);
  return { content: chosenContent([...since, saved]), media: posts ? mediaChoiceOf(posts) : saved.media, ...(saved.limit ? { limit: saved.limit } : {}) };
}

/** "posts and stories, photos only": for the line that says what was set. */
export function describeTake({ content, media, limit }: UpdateTake): string {
  const names = (["posts", "stories", "highlights"] as const).filter((kind) => content.includes(kind)).map((kind) => CONTENT_LABELS[kind].toLowerCase());
  const list = names.length < 3 ? names.join(" and ") : `${names[0]}, ${names[1]} and ${names[2]}`;
  const files = media === "all" ? list : `${list}, ${media === "images" ? "photos" : "videos"} only`;
  return limit ? `${files}, ${describeUpdateLimit(limit)}` : files;
}

/** What several accounts have in common: undefined where they differ. */
export function sharedTake(takes: readonly UpdateTake[]): { content: Partial<Record<Content, boolean>>; media?: Media; limit?: UpdateLimit | null } {
  const common = <T>(values: readonly T[]): T | undefined => (values.every((value) => value === values[0]) ? values[0] : undefined);
  const content: Partial<Record<Content, boolean>> = {};
  for (const kind of CONTENT) {
    const on = common(takes.map((take) => take.content.includes(kind)));
    if (on !== undefined) content[kind] = on;
  }
  const media = common(takes.map((take) => take.media));
  const first = takes[0];
  const limit = first && takes.every((take) => isSameLimit(take.limit, first.limit)) ? (first.limit ?? null) : undefined;
  return { content, ...(media ? { media } : {}), ...(limit === undefined ? {} : { limit }) };
}

/** The kinds any of the sites offers, posts first. */
export const contentOffered = (sites: readonly SiteId[]): Content[] => (["posts", "stories", "highlights"] as const).filter((kind) => sites.some((site) => contentChoices(site).includes(kind)));
