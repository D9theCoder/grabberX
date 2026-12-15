import "server-only";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readdir, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, win32 } from "node:path";
import { collect } from "@/server/runner";

const RECYCLE_TIMEOUT_MS = 120_000;

// The paths arrive as base64 JSON on stdin, so no path is ever part of the command and any character is safe.
const SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "Add-Type -AssemblyName Microsoft.VisualBasic",
  "$json = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()))",
  "foreach ($p in @(ConvertFrom-Json $json)) {",
  "  try { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin'); 'ok' } catch { 'fail' }",
  "}",
].join("\n");

/**
 * Moves files to the Windows Recycle Bin from the PC itself, for a phone, which has no desktop shell to do it.
 * One PowerShell process per batch. Returns, in order, whether each path went.
 */
export async function sendToRecycleBin(fullPaths: readonly string[]): Promise<boolean[]> {
  if (fullPaths.length === 0) return [];
  // End-to-end tests run the real server; this keeps their deletes out of the user's Recycle Bin.
  const testBin = process.env.GATHER_TEST_RECYCLE_DIR;
  if (testBin) return moveToTestBin(testBin, fullPaths);
  let out = "";
  const { spawnError } = await collect("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SCRIPT], {
    timeoutMs: RECYCLE_TIMEOUT_MS,
    input: Buffer.from(JSON.stringify(fullPaths), "utf8").toString("base64"),
    onOut: (chunk) => {
      out += chunk.toString("utf8");
    },
  });
  if (spawnError) console.error("grabberX: could not start PowerShell to recycle files.", spawnError);
  const lines = out.split(/\r?\n/).map((line) => line.trim()).filter((line) => line === "ok" || line === "fail");
  return fullPaths.map((_, index) => lines[index] === "ok");
}

/**
 * The test bin is laid out like a real one (`$I` record beside `$R` file), so a restore in a test runs the same code
 * as on Windows.
 */
async function moveToTestBin(bin: string, fullPaths: readonly string[]): Promise<boolean[]> {
  await mkdir(bin, { recursive: true });
  const results: boolean[] = [];
  for (const path of fullPaths) {
    const ext = extname(path);
    let id = randomBytes(3).toString("hex").toUpperCase();
    while (await lstat(join(bin, `$R${id}${ext}`)).catch(() => null)) id = randomBytes(3).toString("hex").toUpperCase();
    try {
      const size = (await lstat(path)).size;
      await rename(path, join(bin, `$R${id}${ext}`));
      await writeFile(join(bin, `$I${id}${ext}`), recycleRecord(path, size, new Date()));
      results.push(true);
    } catch {
      results.push(false);
    }
  }
  return results;
}

/** 100 ns intervals between 1601-01-01 and 1970-01-01, Windows' FILETIME epoch. */
const FILETIME_EPOCH = BigInt("116444736000000000");
const TICKS_PER_MS = BigInt(10_000);
const V1 = BigInt(1);
const V2 = BigInt(2);

/** A version 2 `$I` record, as Windows 10 and 11 write it: header, size, deletion time, then the original path. */
export function recycleRecord(originalPath: string, size: number, deletedAt: Date): Buffer {
  const path = Buffer.from(`${originalPath}\0`, "utf16le");
  const head = Buffer.alloc(28);
  head.writeBigInt64LE(V2, 0);
  head.writeBigInt64LE(BigInt(size), 8);
  head.writeBigInt64LE(BigInt(deletedAt.getTime()) * TICKS_PER_MS + FILETIME_EPOCH, 16);
  head.writeUInt32LE(path.length / 2, 24);
  return Buffer.concat([head, path]);
}

export interface RecycleEntry {
  originalPath: string;
  deletedAt: number;
}

/** Reads a `$I` record: version 1 (Vista to 8.1) keeps a fixed 260-character path, version 2 a counted one. */
export function parseRecycleRecord(data: Buffer): RecycleEntry | null {
  if (data.length < 24) return null;
  const version = data.readBigInt64LE(0);
  const filetime = data.readBigInt64LE(16);
  const deletedAt = Number((filetime - FILETIME_EPOCH) / TICKS_PER_MS);
  let raw: Buffer;
  if (version === V1) {
    raw = data.subarray(24, 24 + 520);
  } else if (version === V2) {
    if (data.length < 28) return null;
    const chars = data.readUInt32LE(24);
    raw = data.subarray(28, 28 + chars * 2);
  } else {
    return null;
  }
  const text = raw.toString("utf16le");
  const end = text.indexOf("\0");
  const originalPath = end === -1 ? text : text.slice(0, end);
  return originalPath ? { originalPath, deletedAt } : null;
}

/** A `$I` record is a few hundred bytes; anything far bigger is not one. */
const RECORD_MAX_BYTES = 4096;

async function readRecord(path: string): Promise<RecycleEntry | null> {
  const handle = await open(path, "r").catch(() => null);
  if (!handle) return null;
  try {
    const buffer = Buffer.alloc(RECORD_MAX_BYTES);
    const { bytesRead } = await handle.read(buffer, 0, RECORD_MAX_BYTES, 0);
    return parseRecycleRecord(buffer.subarray(0, bytesRead));
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

interface BinItem extends RecycleEntry {
  record: string;
  content: string;
}

/**
 * The bins that can hold a file from this path: the test bin, or each user folder of the drive's `$Recycle.Bin`
 * that this process may read (in practice only the signed-in user's own).
 */
async function binsFor(fullPath: string): Promise<string[]> {
  const testBin = process.env.GATHER_TEST_RECYCLE_DIR;
  if (testBin) return [testBin];
  const root = win32.parse(fullPath).root;
  if (!root) return [];
  const top = win32.join(root, "$Recycle.Bin");
  const users = await readdir(top, { withFileTypes: true }).catch(() => []);
  return users.filter((entry) => entry.isDirectory()).map((entry) => win32.join(top, entry.name));
}

/**
 * The bin's records for files with one of `extensions` (lower case, with the dot). A `$I` record keeps the deleted
 * file's extension in its own name, so a bin of thousands of other files costs one directory listing, not a read each.
 */
async function itemsIn(bin: string, extensions: ReadonlySet<string>): Promise<BinItem[]> {
  const names = await readdir(bin).catch(() => [] as string[]);
  const items: BinItem[] = [];
  for (const name of names) {
    if (!name.startsWith("$I") || !extensions.has(extname(name).toLowerCase())) continue;
    const entry = await readRecord(join(bin, name));
    if (entry) items.push({ ...entry, record: join(bin, name), content: join(bin, `$R${name.slice(2)}`) });
  }
  return items;
}

/** Windows paths are compared without case, as the file system does. */
const pathKey = (path: string) => path.replaceAll("/", "\\").toLowerCase();

/**
 * Puts files back where they were from the Recycle Bin, as Explorer's Restore does: the `$R` file moves back to its
 * old path and its `$I` record goes. When a path was deleted more than once, the newest copy comes back. A file whose
 * path is taken again is left in the bin, so nothing is overwritten. Returns, in order, whether each path came back.
 */
export async function restoreFromRecycleBin(fullPaths: readonly string[]): Promise<boolean[]> {
  if (fullPaths.length === 0) return [];
  const byBin = new Map<string, BinItem[]>();
  const extensions = new Set(fullPaths.map((path) => extname(path).toLowerCase()));
  const results: boolean[] = [];
  for (const path of fullPaths) {
    const key = pathKey(path);
    let best: BinItem | null = null;
    for (const bin of await binsFor(path)) {
      let items = byBin.get(bin);
      if (!items) byBin.set(bin, (items = await itemsIn(bin, extensions)));
      for (const item of items) {
        if (pathKey(item.originalPath) === key && (!best || item.deletedAt > best.deletedAt)) best = item;
      }
    }
    results.push(best ? await putBack(best, path) : false);
  }
  return results;
}

async function putBack(item: BinItem, target: string): Promise<boolean> {
  const content = await lstat(item.content).catch(() => null);
  // A folder in the bin is not a media file, and the app never deletes one.
  if (!content?.isFile()) return false;
  if (await lstat(target).catch(() => null)) return false;
  try {
    await mkdir(dirname(target), { recursive: true });
    await rename(item.content, target);
  } catch {
    return false;
  }
  await unlink(item.record).catch(() => {});
  return true;
}

/** For the tests: what a bin holds, by original path. */
export async function listRecycleBin(bin: string): Promise<{ originalPath: string; content: string }[]> {
  const extensions = new Set((await readdir(bin).catch(() => [] as string[])).map((name) => extname(name).toLowerCase()));
  return (await itemsIn(bin, extensions)).map((item) => ({ originalPath: item.originalPath, content: basename(item.content) }));
}
