/**
 * The posts nobody has looked at yet, as the PC counts them, less what was looked at on this phone since, and with
 * what this phone downloaded that the PC hasn't got yet. What this phone has seen waits here until the PC took it, so
 * nothing seen away from home comes back as new. Pure.
 */
import { postKeyOf } from "@grabberx/shared/lib/gallery";
import type { GalleryItem } from "@grabberx/shared/lib/gallery";
import { PHONE_SEEN_BATCH } from "@grabberx/shared/lib/mobile-actions";
import type { PhoneAction } from "@grabberx/shared/lib/mobile-actions";
import type { OfflineIndexFile } from "@grabberx/shared/lib/offline";
import type { SiteId } from "@grabberx/shared/lib/spec";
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
  /** Seen before the PC had it. The PC hears of it once it does, as a post it gets later is new to it again. */
  own?: true;
}

export interface NewPosts {
  /** What the PC said last. Null before it ever did, and from a PC too old to say. */
  known: readonly NewAccount[] | null;
  /** Seen here, and the PC hasn't taken it yet. */
  waiting: readonly SeenPost[];
  /** Downloaded by this phone, and not in the PC's list yet. */
  mine?: readonly NewAccount[];
}

export const NOTHING_NEW: NewPosts = { known: null, waiting: [] };

const idOf = (account: string, key: string) => `${account}/${key}`;

const idsOf = (accounts: readonly NewAccount[] = []) => new Set(accounts.flatMap(({ folder, keys }) => keys.map((key) => idOf(folder, key))));

function filtered(accounts: readonly NewAccount[], keep: (id: string) => boolean): NewAccount[] {
  return accounts.map(({ folder, keys }) => ({ folder, keys: keys.filter((key) => keep(idOf(folder, key))) })).filter(({ keys }) => keys.length > 0);
}

/** The new posts of each album that has any, or null while nothing is known. */
export function newKeys({ known, waiting, mine = [] }: NewPosts): ReadonlyMap<string, ReadonlySet<string>> | null {
  if (!known) return null;
  const seen = new Set(waiting.map(({ account, key }) => idOf(account, key)));
  const left = new Map<string, Set<string>>();
  for (const { folder, keys } of [...known, ...mine]) {
    for (const key of keys) {
      if (seen.has(idOf(folder, key))) continue;
      const own = left.get(folder);
      if (own) own.add(key);
      else left.set(folder, new Set([key]));
    }
  }
  return left;
}

/** The posts of files this phone downloaded, of those the PC doesn't have or of those it does. */
export function downloadedPosts(files: readonly { folder: string; path: string; sent: number }[], siteOf: (folder: string) => SiteId | undefined, onPc: boolean): NewAccount[] {
  const posts = new Map<string, Set<string>>();
  for (const { folder, path, sent } of files) {
    if ((sent === 1) !== onPc) continue;
    const keys = posts.get(folder) ?? new Set();
    posts.set(folder, keys.add(postKeyOf({ path, name: path.slice(path.lastIndexOf("/") + 1) }, siteOf(folder))));
  }
  return [...posts].map(([folder, keys]) => ({ folder, keys: [...keys] }));
}

/** What this phone downloaded is new here at once. One just sent stays so until the PC's list has it. */
export function withDownloads(state: NewPosts, unsent: readonly NewAccount[], sent: readonly NewAccount[]): NewPosts {
  const before = state.mine ?? [];
  const [had, now, onPc] = [idsOf(before), idsOf(unsent), idsOf(sent)];
  const mine = [...unsent, ...filtered(before, (id) => !now.has(id) && onPc.has(id))];
  const ids = idsOf(mine);
  return ids.size === had.size && [...ids].every((id) => had.has(id)) ? state : { ...state, mine };
}

/** Posts looked at here. What isn't new, or was seen before, changes nothing. */
export function seenHere(state: NewPosts, posts: readonly { account: string; keys: Iterable<string> }[], at: number): NewPosts {
  const left = newKeys(state);
  if (!left) return state;
  const added: SeenPost[] = [];
  const mine = idsOf(state.mine);
  const now = new Set<string>();
  for (const { account, keys } of posts) {
    for (const key of keys) {
      if (!left.get(account)?.has(key) || now.has(idOf(account, key))) continue;
      now.add(idOf(account, key));
      added.push({ account, key, at, ...(mine.has(idOf(account, key)) ? { own: true } : {}) });
    }
  }
  return added.length === 0 ? state : { ...state, waiting: [...state.waiting, ...added] };
}

/**
 * The PC's answer. What it no longer calls new needs no telling. `unsent`: what this phone still has to send, which the PC
 * can't list. `now`: when the PC is told of what was seen before it came there.
 */
export function withAnswer(state: NewPosts, known: readonly NewAccount[], unsent: readonly NewAccount[] = [], now = 0): NewPosts {
  const [listed, left, before] = [idsOf(known), idsOf(unsent), idsOf(state.mine)];
  const waiting = state.waiting.flatMap((post) => {
    const id = idOf(post.account, post.key);
    // Sent only a moment ago, it may come in the next answer.
    if (post.own && (left.has(id) || (!listed.has(id) && before.has(id)))) return [post];
    if (!listed.has(id)) return [];
    return [post.own ? { account: post.account, key: post.key, at: Math.max(post.at, now) } : post];
  });
  return { known, waiting, ...(unsent.length > 0 ? { mine: unsent } : {}) };
}

/** The PC took these, so neither side counts them as new any more. */
export function withTold(state: NewPosts, told: readonly SeenPost[]): NewPosts {
  if (told.length === 0) return state;
  const gone = new Set(told.map(({ account, key }) => idOf(account, key)));
  return {
    ...state,
    known: state.known && filtered(state.known, (id) => !gone.has(id)),
    waiting: state.waiting.filter(({ account, key }) => !gone.has(idOf(account, key))),
  };
}

/** The PC marked all it has as seen. What this phone still has to send it hears of later. */
export function withAllSeen(state: NewPosts, at: number): NewPosts {
  const waiting = state.waiting.filter(({ own }) => own);
  const had = new Set(waiting.map(({ account, key }) => idOf(account, key)));
  for (const { folder, keys } of state.mine ?? []) for (const key of keys) if (!had.has(idOf(folder, key))) waiting.push({ account: folder, key, at, own: true });
  return { ...state, known: [], waiting };
}

/** Undo of having seen them, for posts the PC wasn't told of. */
export function unseenAgain(state: NewPosts, posts: readonly SeenPost[]): NewPosts {
  const back = new Set(posts);
  return { ...state, waiting: state.waiting.filter((post) => !back.has(post)) };
}

/** An album's posts follow its new name. */
export function renamedNewPosts(state: NewPosts, from: string, to: string): NewPosts {
  if (from === to) return state;
  const moved = (accounts: readonly NewAccount[]) => accounts.map((each) => (each.folder === from ? { ...each, folder: to } : each));
  return {
    known: state.known && moved(state.known),
    ...(state.mine ? { mine: moved(state.mine) } : {}),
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
  const ordered = waiting.filter(({ own }) => !own).sort((a, b) => (a.account < b.account ? -1 : a.account > b.account ? 1 : a.at - b.at));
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

export function parseNewPosts(text: string | null): NewPosts {
  const value = JSON.parse(text ?? "null") as Partial<NewPosts> | null;
  const known = parseNewAccounts(value?.known);
  const waiting = Array.isArray(value?.waiting) ? value.waiting : [];
  const mine = parseNewAccounts(value?.mine);
  return {
    known,
    ...(mine ? { mine } : {}),
    waiting: waiting.filter((post) => typeof post?.account === "string" && typeof post.key === "string" && typeof post.at === "number").map(({ account, key, at, own }) => ({ account, key, at, ...(own ? { own: true as const } : {}) })),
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
