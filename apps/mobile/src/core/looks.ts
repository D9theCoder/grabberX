/** More like this from the phone's copy of what the PC knows of each picture (ADR-63). Pure. */
import { postKeyOf } from "@grabberx/shared/lib/gallery";
import type { AccountLooks } from "@grabberx/shared/lib/looks-file";
import { mostAlike } from "@grabberx/shared/lib/similar";

/** As the PC has them (`server/similar`). */
const MOST = 120;
const LEAST = 0.4;

export interface Alike {
  account: string;
  path: string;
  score: number;
}

const keyOf = (path: string) => postKeyOf({ path, name: path.slice(path.lastIndexOf("/") + 1) });

/** The look of one file, or null when the copy doesn't have it. */
export function lookOfPath({ paths, looks }: AccountLooks, path: string): Int8Array | null {
  const at = paths.indexOf(path);
  const size = paths.length === 0 ? 0 : looks.length / paths.length;
  return at < 0 ? null : looks.slice(at * size, (at + 1) * size);
}

/** With one more account compared: the most alike so far, best first. `own`: the file's path, in its own account, whose post is left out. */
export function withAccount(found: readonly Alike[], look: Int8Array, account: string, { paths, looks }: AccountLooks, own: string | null): Alike[] {
  if (paths.length === 0 || looks.length !== paths.length * look.length) return [...found];
  const post = own === null ? null : keyOf(own);
  // Under the last of a full list nothing gets in any more.
  const least = found.length < MOST ? LEAST : found.at(-1)!.score;
  const more = mostAlike(look, looks, { most: MOST, least, skip: (index) => post !== null && keyOf(paths[index]!) === post });
  return [...found, ...more.map(({ index, score }) => ({ account, path: paths[index]!, score }))].sort((a, b) => b.score - a.score).slice(0, MOST);
}
