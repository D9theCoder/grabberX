/** Stories and highlights beside an account's posts (ADR-46). */
import { siteDef } from "./sites";
import { CONTENT } from "./spec";
import type { Content, JobSpec, SiteId, StoryKind, StoryUpdates } from "./spec";

type HasContent = Pick<JobSpec, "content">;

/** Where stories and highlights go inside an account's folder, whatever its layout. */
export const STORIES_FOLDER = "Stories";

const IN_STORIES = new RegExp(`^${STORIES_FOLDER}/`, "i");
/** Whether a file of an account, by its path in the account's folder, came from a story or a highlight. */
export const isStoryPath = (path: string): boolean => IN_STORIES.test(path);

export const CONTENT_LABELS: Record<Content, string> = { posts: "Posts", stories: "Stories", highlights: "Highlights" };

export const STORY_UPDATE_LABELS: Record<StoryUpdates, string> = { account: "As downloaded", always: "Always", never: "Never" };
export const STORY_UPDATE_HINTS: Record<StoryUpdates, string> = {
  account: "An account whose stories were downloaded gets new ones with each update.",
  always: "Every Instagram and TikTok account gets its stories with each update, and new downloads start with them on.",
  never: "Updates take posts only. An account with only stories is left as it is.",
};

/** A line under each choice of the Download form. */
export function contentHint(kind: Content, site: SiteId, signedIn: boolean): { text: string; warns: boolean } | undefined {
  if (kind === "posts") return undefined;
  if (!signedIn && storiesNeedSignIn(site)) return { text: `${siteDef(site).label} shows them only to someone who is signed in.`, warns: true };
  return { text: kind === "stories" ? "The ones that are up now. Each is gone after a day." : "The stories kept on the profile.", warns: false };
}

/** The choices with one turned on or off. The last one stays on, so there is always something to download. */
export function toggled(content: readonly Content[], kind: Content, on: boolean): Content[] {
  const next = CONTENT.filter((entry) => (entry === kind ? on : content.includes(entry)));
  return next.length > 0 ? next : [...content];
}

/** What a site's form offers, posts first. */
export const contentChoices = (site: SiteId): Content[] => ["posts", ...siteDef(site).stories];

/** What a new download starts with. */
export const defaultContent = (setting: StoryUpdates | undefined): Content[] => (setting === "always" ? ["stories", "posts"] : ["posts"]);

/** What a download takes. Without a word about it, that is the posts: every download was one before stories came. */
export const contentOf = ({ content }: HasContent): Content[] => CONTENT.filter((kind) => (content ?? ["posts"]).includes(kind));
/** "Posts, stories", posts first as the form has them. */
export function contentText(spec: HasContent): string {
  const words = [...contentOf(spec)].sort((a, b) => Number(b === "posts") - Number(a === "posts")).map((kind) => CONTENT_LABELS[kind]);
  return words.map((word, at) => (at === 0 ? word : word.toLowerCase())).join(", ");
}
export const takesPosts = (spec: HasContent): boolean => contentOf(spec).includes("posts");
export const storiesOf = (spec: HasContent): StoryKind[] => contentOf(spec).filter((kind) => kind !== "posts");
export const isStory = (label: string): label is StoryKind => label === "stories" || label === "highlights";

/** The spec with this content, written one way only: a run of posts alone looks as it always did. */
export function withContent<T extends object>(spec: T, content: readonly Content[]): T {
  const { content: _before, ...rest } = spec as T & HasContent;
  const kinds = CONTENT.filter((kind) => content.includes(kind));
  return (kinds.length === 1 && kinds[0] === "posts" ? rest : { ...rest, content: kinds }) as T;
}

/** The kinds that stay when an account's site changes. Never nothing. */
export function contentFor(site: SiteId, content: readonly Content[]): Content[] {
  const kept = CONTENT.filter((kind) => content.includes(kind) && (kind === "posts" || siteDef(site).stories.includes(kind)));
  return kept.length > 0 ? kept : ["posts"];
}

/**
 * What an update takes: what the account's downloads took, unless the setting says otherwise. Highlights stay a choice of
 * the account. Nothing at all for one that has only stories, when updates leave those out.
 */
export function updateContent(site: SiteId, content: readonly Content[], setting: StoryUpdates): Content[] {
  const wanted = new Set<Content>(setting === "never" ? content.filter((kind) => kind === "posts") : setting === "always" ? [...content, "stories"] : content);
  return CONTENT.filter((kind) => wanted.has(kind) && (kind === "posts" || siteDef(site).stories.includes(kind)));
}

/** gallery-dl's own prefix with "story_" after it, so no story passes for the account's newest post. */
export const storyArchivePrefix = (category: string): string => `${category}story_`;

/** The sites that show stories to nobody without one. */
export const storiesNeedSignIn = (site: SiteId): boolean => site === "instagram";
