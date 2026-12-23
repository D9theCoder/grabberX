import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve, sep } from "node:path";
import { describe, expect } from "vitest";
import { fc, holds } from "@grabberx/shared/testing/property";
import { isAllowedHost, isAllowedOrigin } from "@/server/hosts";
import { MediaPathError, parseRange, parseRelativePath, resolveMediaPath } from "@/server/media";
import { classifyRoute, isSameOriginPost, readSessionCookie, safePathname, SESSION_COOKIE } from "@/server/mobile/gateway";
import { classifyPeer } from "@/server/mobile/network";
import { assertSafeMediaRoot, isReserved, isValidFolderName, resolveAccountDir } from "@/server/paths";
import { isPublicAddress, isPublicUrl } from "@/server/public-url";
import { parseRecycleRecord, recycleRecord } from "@/server/recycle";

/** Names made to climb out: dots, separators, drives, devices, streams, and their encoded forms. */
const nasty = fc.oneof(
  fc.string({ unit: "binary", maxLength: 12 }),
  fc.array(fc.constantFrom("..", ".", "/", "\\", ":", "%2e", "%2f", "%5c", "\0", "C:", "CON", "nul.txt", "COM1", "a", "Image", " ", "~", "$DATA", "?", "*"), { maxLength: 6 }).map((parts) => parts.join("")),
);
const isDevice = (name: string) => /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);

describe("paths", () => {
  const root = resolve("C:/media");

  holds("an account's folder is always directly inside the library, or refused", [nasty], (name) => {
    let dir: string;
    try {
      dir = resolveAccountDir(root, name);
    } catch {
      return true;
    }
    return relative(root, dir) === name && !name.includes(sep) && !isDevice(name) && isValidFolderName(name);
  }, { runs: 2000 });

  holds("a file's path never leaves its account, whatever is asked for", [nasty, nasty], (first, second) => {
    let segments: string[];
    try {
      segments = parseRelativePath(`${first}/${second}`);
    } catch (error) {
      return error instanceof MediaPathError;
    }
    const account = resolve(root, "alice");
    const full = resolve(account, ...segments);
    return full.startsWith(account + sep) && segments.every((segment) => segment !== ".." && !isDevice(segment)) && relative(account, full).split(sep).join("/") === segments.join("/");
  }, { runs: 2000 });

  holds("a folder of the app's own is never an account, however it is written", [fc.constantFrom("apps", "packages", "node_modules", ".gather", ".git", "docs", "build"), fc.func(fc.boolean())], (name, up) =>
    isReserved([...name].map((letter, at) => (up(at) ? letter.toUpperCase() : letter)).join("")));

  const place = fc.array(fc.constantFrom("Media", "app", "App2", "x"), { maxLength: 3 }).map((parts) => resolve("C:/", ...parts));
  holds("the library and the app's own folder never lie in each other", [place, place, fc.boolean()], (media, own, up) => {
    const asked = up ? media.toUpperCase() : media;
    const [a, b] = [media, own].map((path) => `${path}${path.endsWith(sep) ? "" : sep}`.toLowerCase()) as [string, string];
    let safe = true;
    try {
      assertSafeMediaRoot(asked, [own]);
    } catch {
      safe = false;
    }
    return process.platform !== "win32" || safe === !(a.startsWith(b) || b.startsWith(a));
  });

  const ready = (async () => {
    const media = await mkdtemp(join(tmpdir(), "gx-safety-"));
    await mkdir(join(media, "alice", "Image"), { recursive: true });
    await mkdir(join(media, "bob"));
    await writeFile(join(media, "alice", "Image", "1.jpg"), "x");
    await writeFile(join(media, "bob", "secret.jpg"), "x");
    await writeFile(join(media, "outside.jpg"), "x");
    return media;
  })();
  const step = fc.constantFrom("Image", "1.jpg", "..", "bob", "secret.jpg", "outside.jpg", "alice", ".", "", "Image ", "1.jpg.", "1.jpg::$DATA");
  holds("on the disk too, only the account's own files are found", [fc.constantFrom("alice", "ALICE", "..", "alice/../bob", "."), fc.array(step, { maxLength: 4 })], async (account, steps) => {
    const media = await ready;
    const found = await resolveMediaPath(media, account, steps.join("/")).catch(() => null);
    return !found || (found.full.toLowerCase() + sep).startsWith((join(media, "alice") + sep).toLowerCase());
  }, { runs: 300 });
});

describe("a byte range", () => {
  const number = fc.oneof(fc.constant(""), fc.nat(60).map(String), fc.constantFrom("00", "007", "99999999999999999999"));
  holds("it lies in the file, and is what the browser asked for", [number, number, fc.nat(50)], (from, to, size) => {
    const range = parseRange(`bytes=${from}-${to}`, size);
    if (range === null) return from === "" && to === "";
    if (range === "unsatisfiable") return size === 0 || (from === "" ? Number(to) === 0 : Number(from) >= size || (to !== "" && Number(to) < Number(from)));
    expect(range.start >= 0 && range.start <= range.end && range.end < size).toBe(true);
    if (from === "") return range.end === size - 1 && range.end - range.start + 1 === Math.min(Number(to), size);
    return range.start === Number(from) && range.end === (to === "" ? size - 1 : Math.min(Number(to), size - 1));
  }, { runs: 1000 });
  holds("anything else is read as no range", [fc.string()], (text) => /^\s*bytes=\d*-\d*\s*$/.test(text) || parseRange(text, 100) === null);
});

describe("who may ask what", () => {
  const encodings = (path: string) =>
    fc.func(fc.boolean()).map((on) => [...path].map((letter, at) => (on(at) ? `%${letter.charCodeAt(0).toString(16).padStart(2, "0")}` : letter)).join(""));
  const outside = fc.constantFrom("/api/health", "/api/library/backup", "/library", "/settings", "/", "/api/run", "/m/../library", "/api/smooth/library", "/_next/static/x.js", "/m/api/act/", "/m/api/ACT", "/api/media/zip/..", "/__proto__", "/constructor");

  holds("a phone reaches no page or route that isn't listed, however its path is written", [outside.chain(encodings), fc.constantFrom("GET", "POST", "PUT", "DELETE", "HEAD", "post", "PATCH", undefined)], (path, method) =>
    classifyRoute(method, path) === "blocked", { runs: 1000 });
  holds("only GET, HEAD and POST do anything", [fc.string(), fc.constantFrom("/m/api/act", "/m/api/downloads", "/api/media", "/m/pair")], (method, path) =>
    /^(get|head|post)$/i.test(method) || classifyRoute(method, path) === "blocked");
  holds("a path that climbs or hides a separator is refused", [nasty], (path) => {
    const safe = safePathname(`/${path}`);
    if (safe === null) return true;
    return safe.split("/").every((segment) => !/^\.{1,2}$|[\\/\0]/.test(decodeURIComponent(segment)));
  }, { runs: 1000 });

  const cookie = fc.stringMatching(/^[A-Za-z0-9_-]{8,40}$/);
  holds("the session is read from its own cookie only", [cookie, cookie, fc.constantFrom("", "x", " ")], (mine, other, before) => {
    expect(readSessionCookie(`${before}${SESSION_COOKIE}x=${other}; ${SESSION_COOKIE}=${mine}; z=${other}`)).toBe(mine);
    expect(readSessionCookie(`x${SESSION_COOKIE}=${other}`)).toBeNull();
  });
  holds("a write from another page is refused", [fc.webAuthority(), fc.webAuthority()], (page, host) => {
    const same = new URL(`http://${page}`).host === host;
    return isSameOriginPost({ origin: `http://${page}`, host }) === same && !isSameOriginPost({ origin: "null", host });
  });
  holds("the app answers only under its own address", [fc.webAuthority()], (host) => {
    const own = /^(127\.0\.0\.1|localhost):3210$/i.test(host);
    return isAllowedHost(host) === own && isAllowedOrigin(`http://${host}`) === own && !isAllowedOrigin(`https://${host}`) && !isAllowedOrigin("null");
  }, { examples: [["localhost:3210"], ["127.0.0.1:3210.evil.example"], ["127.0.0.1:32100"]] });
});

describe("addresses of the PC's own network", () => {
  const octet = fc.nat(255);
  const own = fc.oneof(
    fc.tuple(fc.constantFrom(0, 10, 127), octet, octet, octet),
    fc.tuple(fc.constant(172), fc.integer({ min: 16, max: 31 }), octet, octet),
    fc.tuple(fc.constantFrom(192), fc.constant(168), octet, octet),
    fc.tuple(fc.constant(169), fc.constant(254), octet, octet),
    fc.tuple(fc.constant(100), fc.integer({ min: 64, max: 127 }), octet, octet),
    fc.tuple(fc.integer({ min: 224, max: 255 }), octet, octet, octet),
  );
  const hex = (a: number, b: number) => ((a << 8) | b).toString(16);
  const spelled = ([a, b, c, d]: readonly [number, number, number, number]) => [
    `${a}.${b}.${c}.${d}`,
    `::ffff:${a}.${b}.${c}.${d}`,
    `::ffff:${hex(a, b)}:${hex(c, d)}`,
    `0:0:0:0:0:ffff:${hex(a, b)}:${hex(c, d)}`,
    `64:ff9b::${hex(a, b)}:${hex(c, d)}`,
    `2002:${hex(a, b)}:${hex(c, d)}::1`,
  ];
  const v6 = fc.constantFrom("::1", "0:0:0:0:0:0:0:1", "0000::0001", "::", "0:0:0:0:0:0:0:0", "fe80::1%eth0", "FD00::1", "fd00:0:0:0:0:0:0:1", "ff02::1", "FE80:0::1");

  holds("no spelling of one is public", [fc.oneof(own.chain((address) => fc.constantFrom(...spelled(address))), v6)], (address) => {
    expect(isPublicAddress(address)).toBe(false);
    expect(isPublicAddress(`[${address}]`)).toBe(false);
  }, { runs: 1000 });
  holds("nor as a number, in hex or in octal in an address", [own], async ([a, b, c, d]) => {
    const value = ((a << 24) | (b << 16) | (c << 8) | d) >>> 0;
    const anywhere = async () => ["93.184.216.34"];
    for (const host of [value, `0x${value.toString(16)}`, `0${a.toString(8)}.${b}.${c}.${d}`, `${a}.${b}.${(c << 8) | d}`]) {
      expect(await isPublicUrl(`http://${host}/`, anywhere)).toBe(false);
    }
  });
  holds("one such address among many is enough to refuse a name", [own, fc.nat(4)], async ([a, b, c, d], at) => {
    const addresses = ["93.184.216.34", "1.1.1.1", "8.8.8.8", "9.9.9.9"];
    addresses.splice(at, 0, `${a}.${b}.${c}.${d}`);
    return !(await isPublicUrl("https://name.example/", async () => addresses));
  });
  holds("a peer the gateway takes is never on the public internet", [fc.oneof(fc.ipV4(), fc.ipV6())], (address) => classifyPeer(address) === "public" || !isPublicAddress(address), { runs: 1000 });
});

describe("the Recycle Bin's record", () => {
  const path = fc.stringMatching(/^[A-Za-z0-9 _.\u00e9\u4e00-\u4eff\\]{1,300}$/).map((rest) => `D:\\${rest}`);
  holds("it reads back as the path and time it was made of", [path, fc.nat(Number.MAX_SAFE_INTEGER), fc.date({ min: new Date(0), max: new Date("2200-01-01"), noInvalidDate: true })], (original, size, at) => {
    expect(parseRecycleRecord(recycleRecord(original, size, at))).toEqual({ originalPath: original, deletedAt: at.getTime() });
  });
  holds("bytes that are no record give nothing, and never an error", [fc.uint8Array({ maxLength: 80 })], (bytes) => {
    const read = parseRecycleRecord(Buffer.from(bytes));
    return read === null || read.originalPath !== "";
  }, { runs: 1000 });
});
