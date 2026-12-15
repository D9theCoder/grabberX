/** Albums the user makes: named lists of posts from any accounts, kept in `gallery.json` beside the favorites. */

export const ALBUM_NAME_MAX = 60;
/** More than anyone keeps by hand; it bounds the state file. */
export const ALBUMS_MAX = 200;
export const ALBUM_POSTS_MAX = 20_000;

/** A post in an album: its account and post key, as a favorite is kept. */
export interface AlbumPost {
  account: string;
  key: string;
}

export interface Album {
  id: string;
  name: string;
  createdAt: number;
  posts: AlbumPost[];
}

export interface AlbumSummary {
  id: string;
  name: string;
  posts: number;
}

/** The name as it is kept, or what is wrong with it. */
export function albumName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  if (typeof raw !== "string") return { ok: false, error: "Name the album." };
  // Line breaks and tabs would break the one-line places a name is shown.
  const name = raw.replace(/\s+/g, " ").trim();
  if (name === "") return { ok: false, error: "Name the album." };
  if (name.length > ALBUM_NAME_MAX) return { ok: false, error: `Keep the name to ${ALBUM_NAME_MAX} characters.` };
  return { ok: true, name };
}

export const isAlbumId = (value: unknown): value is string => typeof value === "string" && /^[a-z0-9]{6,32}$/.test(value);

/** Names compare without case, so "Cats" and "cats" can't both exist. */
export const sameAlbumName = (a: string, b: string) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

/** Adds posts not already in the album, in order, up to the cap. Returns how many went in. */
export function addAlbumPosts(album: Album, posts: readonly AlbumPost[], accountKey: (account: string) => string): number {
  const keyOf = (post: AlbumPost) => `${accountKey(post.account)}\0${post.key}`;
  const have = new Set(album.posts.map(keyOf));
  let added = 0;
  for (const post of posts) {
    if (album.posts.length >= ALBUM_POSTS_MAX) break;
    const key = keyOf(post);
    if (have.has(key)) continue;
    have.add(key);
    album.posts.push({ account: post.account, key: post.key });
    added++;
  }
  return added;
}

/** Takes posts out of the album. Returns how many went. */
export function removeAlbumPosts(album: Album, posts: readonly AlbumPost[], accountKey: (account: string) => string): number {
  const gone = new Set(posts.map((post) => `${accountKey(post.account)}\0${post.key}`));
  const before = album.posts.length;
  album.posts = album.posts.filter((post) => !gone.has(`${accountKey(post.account)}\0${post.key}`));
  return before - album.posts.length;
}
