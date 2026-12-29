/**
 * The posts nobody has looked at yet, as the PC counts them, less what was looked at on this phone since. What this phone
 * has seen waits here until the PC took it, so nothing seen away from home comes back as new. Pure.
 */
import { timeSections, viewerFiles } from "@grabberx/shared/gallery/sections";
import type { GridTile, ViewerFile } from "@grabberx/shared/gallery/sections";
import { postKeyOf, toPosts } from "@grabberx/shared/lib/gallery";
import type { GalleryItem } from "@grabberx/shared/lib/gallery";
import { PHONE_SEEN_BATCH } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import { compareNames } from "@grabberx/shared/lib/post-info";
import type { Favorites } from "./favorites";
import { filesByAccount, galleryItem } from "./library";
import type { Listing } from "./listing";

export interface NewAccount {
  folder: string;
  keys: readonly string[];
}

export interface SeenPost {
  account: string;
  key: string;
  at: number;
}

export interface NewPosts {
  /** What the PC said last. Null before it ever did, and from a PC too old to say. */
  known: readonly NewAccount[] | null;
  /** Seen here, and the PC hasn't taken it yet. */
  waiting: readonly SeenPost[];
}

export const NOTHING_NEW: NewPosts = { known: null, waiting: [] };

const idOf = (account: string, key: string) => `${account}/${key}`;

/** The new posts of each album that has any, or null while nothing is known. */
export function newKeys({ known, waiting }: NewPosts): ReadonlyMap<string, ReadonlySet<string>> | null {
  if (!known) return null;
  const seen = new Set(waiting.map(({ account, key }) => idOf(account, key)));
  const left = new Map<string, ReadonlySet<string>>();
  for (const { folder, keys } of known) {
    const own = new Set(keys.filter((key) => !seen.has(idOf(folder, key))));
    if (own.size > 0) left.set(folder, own);
  }
  return left;
}

/** Posts looked at here. What isn't new, or was seen before, changes nothing. */
export function seenHere(state: NewPosts, posts: readonly { account: string; keys: Iterable<string> }[], at: number): NewPosts {
  const left = newKeys(state);
  if (!left) return state;
  const added: SeenPost[] = [];
  const now = new Set<string>();
  for (const { account, keys } of posts) {
    for (const key of keys) {
      if (!left.get(account)?.has(key) || now.has(idOf(account, key))) continue;
      now.add(idOf(account, key));
      added.push({ account, key, at });
    }
  }
  return added.length === 0 ? state : { ...state, waiting: [...state.waiting, ...added] };
}

/** The PC's answer. What it no longer calls new needs no telling. */
export function withAnswer(state: NewPosts, known: readonly NewAccount[]): NewPosts {
  const listed = new Set(known.flatMap(({ folder, keys }) => keys.map((key) => idOf(folder, key))));
  return { known, waiting: state.waiting.filter(({ account, key }) => listed.has(idOf(account, key))) };
}

/** The PC took these, so neither side counts them as new any more. */
export function withTold(state: NewPosts, told: readonly SeenPost[]): NewPosts {
  if (told.length === 0) return state;
  const gone = new Set(told.map(({ account, key }) => idOf(account, key)));
  return {
    known: state.known && state.known.map(({ folder, keys }) => ({ folder, keys: keys.filter((key) => !gone.has(idOf(folder, key))) })).filter(({ keys }) => keys.length > 0),
    waiting: state.waiting.filter(({ account, key }) => !gone.has(idOf(account, key))),
  };
}

/** Undo of having seen them, for posts the PC wasn't told of. */
export function unseenAgain(state: NewPosts, posts: readonly SeenPost[]): NewPosts {
  const back = new Set(posts);
  return { ...state, waiting: state.waiting.filter((post) => !back.has(post)) };
}

/** An album's posts follow its new name. */
export function renamedNewPosts(state: NewPosts, from: string, to: string): NewPosts {
  if (from === to) return state;
  return {
    known: state.known && state.known.map((each) => (each.folder === from ? { ...each, folder: to } : each)),
    waiting: state.waiting.map((post) => (post.account === from ? { ...post, account: to } : post)),
  };
}

export interface SeenBatch {
  action: Extract<PhoneAction, { action: "posts.seen" }>;
  posts: SeenPost[];
}

/**
 * The waiting posts in requests the PC accepts: no more posts than its limit, no bigger than `bytes`. Posts of one album
 * seen at one time share an entry; one time for posts seen apart would hide what came in between.
 */
export function seenBatches(waiting: readonly SeenPost[], bytes: number): SeenBatch[] {
  const encoder = new TextEncoder();
  const size = (value: unknown) => encoder.encode(JSON.stringify(value)).length + 1;
  const batches: (SeenBatch & { size: number })[] = [];
  const ordered = [...waiting].sort((a, b) => (a.account < b.account ? -1 : a.account > b.account ? 1 : a.at - b.at));
  for (const post of ordered) {
    let batch = batches.at(-1);
    const entry = size({ account: post.account, keys: [], at: post.at });
    if (!batch || batch.posts.length >= PHONE_SEEN_BATCH || batch.size + entry + size(post.key) > bytes) {
      batch = { action: { action: "posts.seen", seen: [] }, posts: [], size: size({ action: "posts.seen", seen: [] }) };
      batches.push(batch);
    }
    const last = batch.action.seen.at(-1);
    if (last && last.account === post.account && last.at === post.at) last.keys.push(post.key);
    else {
      batch.action.seen.push({ account: post.account, keys: [post.key], at: post.at });
      batch.size += entry;
    }
    batch.posts.push(post);
    batch.size += size(post.key);
  }
  return batches.map(({ action, posts }) => ({ action, posts }));
}

/** The files of these posts, as a collection the grid shows. */
export function newPostsOf(listing: Listing, keys: ReadonlyMap<string, ReadonlySet<string>>): Favorites {
  const byAccount = filesByAccount(listing);
  const source = new Map<string, OfflineIndexFile>();
  const accounts: Favorites["accounts"] = [];
  for (const { folder, site } of listing.accounts) {
    const wanted = keys.get(folder);
    if (!wanted) continue;
    const found = new Set<string>();
    const items: GalleryItem[] = [];
    for (const file of byAccount.get(folder) ?? []) {
      const item = galleryItem(file);
      const key = postKeyOf(item, site);
      if (!wanted.has(key)) continue;
      found.add(key);
      source.set(file.id, file);
      items.push(item);
    }
    if (items.length > 0) accounts.push({ account: folder, site, items, posts: found.size });
  }
  accounts.sort((a, b) => compareNames(a.account, b.account));
  return { accounts, posts: accounts.reduce((sum, account) => sum + account.posts, 0), source };
}

/** Every post of one album, for sorting all of it. */
export function allPostsOf(listing: Listing, folder: string): Favorites {
  const site = listing.accounts.find((account) => account.folder === folder)?.site;
  const keys = new Set((filesByAccount(listing).get(folder) ?? []).map((file) => postKeyOf(galleryItem(file), site)));
  return newPostsOf(listing, new Map([[folder, keys]]));
}

/** The files one after another, newest post first, a post's own files together. */
export function filesInOrder({ accounts }: Favorites, now: number): ViewerFile[] {
  const tiles: GridTile[] = accounts.flatMap(({ account, site, items }) => toPosts(items, site).map((post) => ({ account, site, post })));
  return viewerFiles(timeSections(tiles, now));
}

export function parseNewPosts(text: string | null): NewPosts {
  const value = JSON.parse(text ?? "null") as Partial<NewPosts> | null;
  const known = parseNewAccounts(value?.known);
  const waiting = Array.isArray(value?.waiting) ? value.waiting : [];
  return {
    known,
    waiting: waiting.filter((post) => typeof post?.account === "string" && typeof post.key === "string" && typeof post.at === "number").map(({ account, key, at }) => ({ account, key, at })),
  };
}

/** The PC's list, or null when it isn't one. */
export function parseNewAccounts(value: unknown): NewAccount[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((each: Partial<NewAccount> | null) =>
    typeof each?.folder === "string" && Array.isArray(each.keys) ? [{ folder: each.folder, keys: each.keys.filter((key) => typeof key === "string") }] : [],
  );
}

/** What a screen shows while it is open: what it had, and what came in since. The same object while nothing did. */
export function mergedKeys(held: ReadonlyMap<string, ReadonlySet<string>> | null, now: ReadonlyMap<string, ReadonlySet<string>> | null): ReadonlyMap<string, ReadonlySet<string>> | null {
  if (!held || !now) return held ?? now;
  let next: Map<string, ReadonlySet<string>> | null = null;
  for (const [account, keys] of now) {
    const had = held.get(account);
    if (had && [...keys].every((key) => had.has(key))) continue;
    next ??= new Map(held);
    next.set(account, new Set([...(had ?? []), ...keys]));
  }
  return next ?? held;
}

/** Past this part of the screen's width, letting go decides. */
const SWIPE_PART = 0.28;
/** So does a flick, dp a second, that went at least this far. */
const FLICK = 800;
const FLICK_FROM = 24;

/** What letting go of quick sort's file means there: right keeps, left deletes, up is a favorite. Null puts it back. */
export function swipeVerdict({ x, y, vx, vy }: { x: number; y: number; vx: number; vy: number }, width: number): "keep" | "delete" | "favorite" | null {
  "worklet";
  const far = width * SWIPE_PART;
  if (-y > Math.abs(x)) return -y > far || (-y > FLICK_FROM && -vy > FLICK) ? "favorite" : null;
  if (Math.abs(x) <= far && !(Math.abs(x) > FLICK_FROM && Math.abs(vx) > FLICK && Math.sign(vx) === Math.sign(x))) return null;
  return x > 0 ? "keep" : "delete";
}
