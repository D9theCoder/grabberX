/** Captions between the PC and a phone: the PC's copy for a phone that is away from it, and what a phone's own downloads noted down. */
import { z } from "zod";
import { readPostMetadata } from "./post-metadata";
import type { PostMetadata } from "./post-metadata";

/** A post by its key in its account's folder, as `postKeyOf` has it. Short, as there can be tens of thousands. */
export type CaptionRow = [post: string, caption: string | null, url: string | null, postedAt: number | null];

export const rowOf = (post: string, { caption, url, postedAt }: PostMetadata): CaptionRow => [post, caption, url, postedAt];

/** What came over the network, or null for a row that says nothing or names no post. */
export function readCaptionRow(value: unknown): { post: string; said: PostMetadata } | null {
  if (!Array.isArray(value) || typeof value[0] !== "string" || value[0] === "" || value[0].length > 1024) return null;
  const said = readPostMetadata({ caption: value[1], url: value[2], postedAt: value[3] });
  return said && { post: value[0], said };
}

/** The most posts and bytes a phone sends in one request. */
export const CAPTIONS_AT_ONCE = 500;
export const CAPTIONS_BODY_BYTES = 1024 * 1024;

export const phoneCaptionsSchema = z.strictObject({ account: z.string().min(1).max(64), posts: z.array(z.unknown()).max(CAPTIONS_AT_ONCE) });
