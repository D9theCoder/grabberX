/** What an account's updates take: posts, stories, highlights, photos, videos. Set per account in "Update with limits". */
import { z } from "zod";
import { CONTENT } from "./spec";
import type { Content, JobSpec, Media, SiteId, StoryKind } from "./spec";
import { chosenContent, CONTENT_LABELS, contentChoices, takesPosts, withUpdateContent } from "./stories";

export interface UpdateTake {
  content: Content[];
  media: Media;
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

/** Only what is to change, so several accounts with different choices keep the rest of theirs. */
export const takePatchSchema = z.strictObject({
  content: z.partialRecord(z.enum(CONTENT), z.boolean()).optional(),
  media: z.enum(MEDIA).optional(),
  /** This update alone: the ones after it take what they took before. */
  once: z.boolean().optional(),
});
export type TakePatch = z.output<typeof takePatchSchema>;

/** Under stories and highlights, where they can be turned on. */
export const TAKE_HINTS: Record<StoryKind, string> = { stories: "The ones that are up at the time. Each is gone after a day.", highlights: "The stories kept on the profile." };

export const NOTHING_TAKEN = "Turn on posts, stories or highlights.";

export const isSameTake = (a: UpdateTake, b: UpdateTake): boolean => a.media === b.media && CONTENT.every((kind) => a.content.includes(kind) === b.content.includes(kind));

/** The change on top of what an account has, for what its site offers. Null when nothing would be left to take. */
export function patchedTake(site: SiteId, now: UpdateTake, patch: TakePatch): UpdateTake | null {
  const offered = contentChoices(site);
  const content = CONTENT.filter((kind) => offered.includes(kind) && (patch.content?.[kind] ?? now.content.includes(kind)));
  return content.length === 0 ? null : { content, media: patch.media ?? now.media };
}

/** A spec that takes this. `usual`: what the account takes otherwise, where this is for one time. */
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
  return { content: chosenContent([...since, saved]), media: posts ? mediaChoiceOf(posts) : saved.media };
}

/** "posts and stories, photos only": for the line that says what was set. */
export function describeTake({ content, media }: UpdateTake): string {
  const names = (["posts", "stories", "highlights"] as const).filter((kind) => content.includes(kind)).map((kind) => CONTENT_LABELS[kind].toLowerCase());
  const list = names.length < 3 ? names.join(" and ") : `${names[0]}, ${names[1]} and ${names[2]}`;
  return media === "all" ? list : `${list}, ${media === "images" ? "photos" : "videos"} only`;
}

/** What several accounts have in common: undefined where they differ. */
export function sharedTake(takes: readonly UpdateTake[]): { content: Partial<Record<Content, boolean>>; media?: Media } {
  const common = <T>(values: readonly T[]): T | undefined => (values.every((value) => value === values[0]) ? values[0] : undefined);
  const content: Partial<Record<Content, boolean>> = {};
  for (const kind of CONTENT) {
    const on = common(takes.map((take) => take.content.includes(kind)));
    if (on !== undefined) content[kind] = on;
  }
  const media = common(takes.map((take) => take.media));
  return { content, ...(media ? { media } : {}) };
}

/** The kinds any of the sites offers, posts first. */
export const contentOffered = (sites: readonly SiteId[]): Content[] => (["posts", "stories", "highlights"] as const).filter((kind) => sites.some((site) => contentChoices(site).includes(kind)));
