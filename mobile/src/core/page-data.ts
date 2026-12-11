/**
 * Reads the data behind one of the PC's phone pages.
 *
 * The PC has no JSON route for History past the newest 20 runs, one run's log, its settings, or whether an account
 * is paused. Its web pages hold all of it, and answer a paired phone that asks for the page's data (`RSC: 1`) with
 * rows of `<id>:<json>`. This reads only as much of that format as plain data needs.
 */

/** What the page's data says instead of a page that isn't there. */
const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";

type Rows = Map<string, unknown>;

/** How many UTF-16 units from `start` make up `bytes` bytes of UTF-8. */
function lengthOfBytes(text: string, start: number, bytes: number): number {
  let at = start;
  for (let seen = 0; seen < bytes && at < text.length; ) {
    const code = text.codePointAt(at)!;
    seen += code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
    at += code > 0xffff ? 2 : 1;
  }
  return at - start;
}

export function readRows(text: string): { rows: Rows; texts: Set<string>; notFound: boolean } {
  const rows: Rows = new Map();
  const texts = new Set<string>();
  let notFound = false;
  for (let at = 0; at < text.length; ) {
    const colon = text.indexOf(":", at);
    if (colon < 0) break;
    const id = text.slice(at, colon);
    // A long string has its length in front instead of a newline behind.
    const long = /^T([0-9a-f]+),/.exec(text.slice(colon + 1, colon + 20));
    if (long) {
      const start = colon + 1 + long[0].length;
      const length = lengthOfBytes(text, start, parseInt(long[1]!, 16));
      rows.set(id, text.slice(start, start + length));
      texts.add(id);
      at = start + length;
      continue;
    }
    let end = text.indexOf("\n", colon);
    if (end < 0) end = text.length;
    const body = text.slice(colon + 1, end);
    if (body.startsWith("E{") && body.includes(NOT_FOUND)) notFound = true;
    if (/^[[{"]/.test(body)) {
      try {
        rows.set(id, JSON.parse(body));
      } catch {
        // A row of another kind that happens to start the same way.
      }
    }
    at = end + 1;
  }
  return { rows, texts, notFound };
}

function find(value: unknown, keys: readonly string[]): Record<string, unknown> | null {
  if (value === null || typeof value !== "object") return null;
  if (!Array.isArray(value) && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))) {
    return value as Record<string, unknown>;
  }
  for (const child of Object.values(value)) {
    const found = find(child, keys);
    if (found) return found;
  }
  return null;
}

/** Undoes the format's escapes: `$$` is a dollar sign, `$<id>` points at another row or a part of one. */
function revive(value: unknown, rows: Rows, texts: ReadonlySet<string>, depth: number): unknown {
  if (depth > 40) return undefined;
  if (typeof value === "string") {
    if (!value.startsWith("$")) return value;
    if (value.startsWith("$$")) return value.slice(1);
    if (value === "$undefined") return undefined;
    if (value.startsWith("$D")) return value.slice(2);
    const reference = /^\$([0-9a-f]+)((?::[^:]+)*)$/.exec(value);
    if (!reference || !rows.has(reference[1]!)) return value;
    if (texts.has(reference[1]!)) return rows.get(reference[1]!);
    let target = rows.get(reference[1]!);
    for (const key of reference[2]!.split(":").slice(1)) {
      // An element is written as ["$", type, key, props].
      const part = Array.isArray(target) && target[0] === "$" && key === "props" ? "3" : key;
      target = (target as Record<string, unknown> | undefined)?.[part];
    }
    return revive(target, rows, texts, depth + 1);
  }
  if (Array.isArray(value)) return value.map((item) => revive(item, rows, texts, depth + 1));
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, revive(item, rows, texts, depth + 1)]));
}

export type PageData = { kind: "found"; props: unknown } | { kind: "missing" } | { kind: "unreadable" };

/** The `keys` properties of the one component on the page that has all of them. The rest is left unread. */
export function readPage(text: string, keys: readonly string[]): PageData {
  const { rows, texts, notFound } = readRows(text);
  for (const [id, row] of rows) {
    if (texts.has(id)) continue;
    const found = find(row, keys);
    if (found) {
      return { kind: "found", props: Object.fromEntries(keys.map((key) => [key, revive(found[key], rows, texts, 0)])) };
    }
  }
  return { kind: notFound ? "missing" : "unreadable" };
}
