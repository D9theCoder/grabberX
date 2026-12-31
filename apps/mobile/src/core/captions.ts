/** What posts say, kept on the phone: the PC's own record of it, and what this phone's downloads noted down (ADR-59). Pure. */
import { readCaptionNote } from "@grabberx/shared/lib/caption-step";
import { postKeyOf, toPosts } from "@grabberx/shared/lib/gallery";
import { offlineRelPath } from "@grabberx/shared/lib/offline";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { CAPTIONS_AT_ONCE, CAPTIONS_BODY_BYTES, readCaptionRow, rowOf } from "@grabberx/shared/lib/phone-captions";
import type { CaptionRow } from "@grabberx/shared/lib/phone-captions";
import { postMetadataFromJson } from "@grabberx/shared/lib/post-metadata";
import type { PostMetadata } from "@grabberx/shared/lib/post-metadata";
import { parsePostQuery } from "@grabberx/shared/lib/post-query";
import type { SiteId } from "@grabberx/shared/lib/spec";
import { filesByAccount, galleryItem } from "./library";
import type { Listing } from "./listing";
import type { FoundPosts } from "./post-search";

/** One account's posts by key (`postKeyOf`). */
export type CaptionBook = Map<string, PostMetadata>;

/** Folders are one on Windows whatever their case. */
export const captionFolder = (folder: string) => folder.toLowerCase();

/** What isn't known takes nothing away from what was. */
export function addCaption(book: CaptionBook, post: string, said: PostMetadata): void {
  const known = book.get(post);
  book.set(post, { caption: said.caption ?? known?.caption ?? null, url: said.url ?? known?.url ?? null, postedAt: said.postedAt ?? known?.postedAt ?? null });
}

export function bookOf(rows: unknown): CaptionBook {
  const book: CaptionBook = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const read = readCaptionRow(row);
    if (read) addCaption(book, read.post, read.said);
  }
  return book;
}

export const rowsOf = (book: CaptionBook): CaptionRow[] => [...book].map(([post, said]) => rowOf(post, said));

/** The rows in as many requests as the PC's limits ask for. */
export function captionParts(rows: readonly CaptionRow[]): CaptionRow[][] {
  const parts: CaptionRow[][] = [];
  let room = 0;
  for (const row of rows) {
    // A character is at most three bytes, or six where JSON has to write it by its number.
    const bytes = JSON.stringify(row).length * 3;
    if (parts.length === 0 || room < bytes || parts.at(-1)!.length >= CAPTIONS_AT_ONCE) {
      parts.push([]);
      room = CAPTIONS_BODY_BYTES * 0.9;
    }
    parts.at(-1)!.push(row);
    room -= bytes;
  }
  return parts;
}

/** Empty for a file that is missing or damaged. */
export function parseBook(text: string | null): CaptionBook {
  try {
    return bookOf(JSON.parse(text ?? "[]"));
  } catch {
    return new Map();
  }
}

/** The two places a phone saves to, `Store.kt`: folder and path come after them. */
const SAVED = /\/(?:no_backup\/phone\/library|Pictures\/grabberX)\/([^/]+)\/(.+)$/;

const stemOf = (path: string) => path.replace(/\.[^./]*$/, "").toLowerCase();

/**
 * The name a noted file has on this phone. gallery-dl corrects an ending that doesn't fit what it downloaded, after it
 * noted the file down, and a post without a number of its own goes by its file's name.
 */
export function namesOnPhone(files: readonly { folder: string; path: string }[]): (folder: string, path: string) => string {
  const names = new Map(files.map(({ folder, path }) => [`${captionFolder(folder)}/${stemOf(path)}`, path]));
  return (folder, path) => names.get(`${captionFolder(folder)}/${stemOf(path)}`) ?? path;
}

/** What a run noted down, by account folder. A line cut off by a stop is left out. */
export function notesOf(text: string, nameOf: (folder: string, path: string) => string): Map<string, CaptionBook> {
  const found = new Map<string, CaptionBook>();
  for (const line of text.split("\n")) {
    const note = line === "" ? null : readCaptionNote(line);
    const place = note && SAVED.exec(note.file);
    const said = place && postMetadataFromJson(line);
    if (!said) continue;
    const folder = place[1]!;
    const path = nameOf(folder, place[2]!);
    const book = found.get(captionFolder(folder)) ?? new Map();
    found.set(captionFolder(folder), book);
    addCaption(book, postKeyOf({ name: path.slice(path.lastIndexOf("/") + 1), path }, note.site), said);
  }
  return found;
}

/** What is known of the file's post, or null. */
export function captionOf(book: CaptionBook, file: Pick<OfflineIndexFile, "folder" | "filename">, site: SiteId | undefined): PostMetadata | null {
  return book.get(postKeyOf({ name: file.filename, path: offlineRelPath(file.folder, file.filename) }, site)) ?? null;
}

/** As many as the PC answers. */
const MAX_FOUND = 500;

/** The PC's own search (`post-search.ts` there) on what this phone keeps: every word, in any case, and the newest of what matches. */
export function searchCaptions(listing: Listing, raw: string, bookFor: (folder: string) => CaptionBook): FoundPosts {
  const { words, from = Number.NEGATIVE_INFINITY, to = Number.POSITIVE_INFINITY } = parsePostQuery(raw);
  const wanted = words.map((word) => word.toLowerCase());
  const files = filesByAccount(listing);
  let any = false;
  const found: { folder: string; key: string; at: number }[] = [];
  for (const { folder, site } of listing.accounts) {
    const book = bookFor(folder);
    const matching = new Set<string>();
    for (const [post, { caption }] of book) {
      if (caption === null) continue;
      any = true;
      const text = caption.toLowerCase();
      if (wanted.every((word) => text.includes(word))) matching.add(post);
    }
    if (matching.size === 0) continue;
    for (const post of toPosts((files.get(folder) ?? []).map(galleryItem), site)) {
      if (matching.has(post.key) && post.postedAt >= from && post.postedAt < to) found.push({ folder, key: post.key, at: post.postedAt });
    }
  }
  const newest = found.sort((a, b) => b.at - a.at).slice(0, MAX_FOUND);
  const accounts = new Map<string, string[]>();
  for (const { folder, key } of newest) accounts.set(folder, [...(accounts.get(folder) ?? []), key]);
  return { accounts: [...accounts].map(([folder, keys]) => ({ folder, keys })), cut: found.length > MAX_FOUND, reading: false, noCaptions: !any };
}
