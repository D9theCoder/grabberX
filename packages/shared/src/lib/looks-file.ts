/**
 * What the PC knows of how an account's pictures look, as a phone keeps it (ADR-63): the paths as one line of ASCII JSON,
 * then a look for each, one after another, as in `similar.sqlite3`. A phone reads some tens of MB of this at once, so the
 * looks stay the bytes they are.
 */
const LINE_END = 10;
/** The numbers in one look. */
export const LOOK_SIZE = 384;

export interface AccountLooks {
  paths: string[];
  looks: Int8Array;
}

export function packLooks({ paths, looks }: AccountLooks): Uint8Array {
  // Escaped, each character is one byte, which the phone reads without decoding.
  const head = JSON.stringify(paths).replace(/[\u007f-\uffff]/g, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, "0")}`);
  const all = new Uint8Array(head.length + 1 + looks.length);
  for (let at = 0; at < head.length; at += 1) all[at] = head.charCodeAt(at);
  all[head.length] = LINE_END;
  all.set(new Uint8Array(looks.buffer, looks.byteOffset, looks.length), head.length + 1);
  return all;
}

/** Null for a file that is cut short or isn't one. */
export function unpackLooks(bytes: Uint8Array): AccountLooks | null {
  const end = bytes.indexOf(LINE_END);
  if (end < 0) return null;
  let head = "";
  for (let at = 0; at < end; at += 4096) head += String.fromCharCode(...bytes.subarray(at, Math.min(end, at + 4096)));
  try {
    const paths: unknown = JSON.parse(head);
    const looks = new Int8Array(bytes.buffer, bytes.byteOffset + end + 1, bytes.length - end - 1);
    if (!Array.isArray(paths) || !paths.every((path) => typeof path === "string")) return null;
    if (looks.length !== paths.length * LOOK_SIZE) return null;
    return { paths, looks };
  } catch {
    return null;
  }
}
