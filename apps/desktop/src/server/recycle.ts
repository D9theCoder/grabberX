import "server-only";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, win32 } from "node:path";
import { retryTransient } from "@/server/fs-retry";
import { collect } from "@/server/runner";

const RECYCLE_TIMEOUT_MS = 120_000;

/** Why a folder stayed where it was. Nothing is lost in any of these. */
export type FolderRefusal = "too-big" | "no-bin" | "failed";

/**
 * Where the signed-in user's Recycle Bin is for a path, and how much it may hold. `no-bin` when it is turned off there
 * or the drive has none, as a network or USB drive.
 */
const BIN_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "try {",
  "$p = ConvertFrom-Json ([Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim())))",
  "Add-Type -TypeDefinition @'",
  "using System; using System.Runtime.InteropServices; using System.Text;",
  "public static class Volume {",
  '  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetVolumePathNameW(string path, StringBuilder root, uint size);',
  '  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern bool GetVolumeNameForVolumeMountPointW(string root, StringBuilder name, uint size);',
  "  public static string Root(string path) { var b = new StringBuilder(1024); return GetVolumePathNameW(path, b, 1024) ? b.ToString() : null; }",
  "  public static string Name(string root) { var b = new StringBuilder(100); return GetVolumeNameForVolumeMountPointW(root, b, 100) ? b.ToString() : null; }",
  "}",
  "'@",
  "$root = [Volume]::Root($p)",
  "if (-not $root) { 'no-bin'; exit }",
  "$volume = [Volume]::Name($root)",
  "if (-not $volume -or (New-Object IO.DriveInfo $root).DriveType -ne 'Fixed') { 'no-bin'; exit }",
  "foreach ($hive in 'HKCU:', 'HKLM:') {",
  "  $policy = Get-ItemProperty -LiteralPath \"$hive\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies\\Explorer\" -ErrorAction SilentlyContinue",
  "  if ($policy -and $policy.NoRecycleFiles -eq 1) { 'no-bin'; exit }",
  "}",
  "$id = [regex]::Match($volume, '\\{[^}]+\\}').Value",
  "$settings = Get-ItemProperty -LiteralPath \"HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\BitBucket\\Volume\\$id\" -ErrorAction SilentlyContinue",
  "if ($settings -and $settings.NukeOnDelete -eq 1) { 'no-bin'; exit }",
  // Without a size of its own, Windows gives the bin at least 5% of the drive.
  "$room = if ($settings -and $null -ne $settings.MaxCapacity) { [int64]$settings.MaxCapacity * 1MB } else { [int64]((New-Object IO.DriveInfo $root).TotalSize * 0.05) }",
  "$bin = $root + '$Recycle.Bin\\' + [Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
  // Windows makes it with the first thing that is deleted on a drive: let that be an empty file of ours.
  "if (-not (Test-Path -LiteralPath $bin)) {",
  "  $first = Join-Path ([IO.Path]::GetDirectoryName($p)) ('grabberx-' + [guid]::NewGuid().ToString('N') + '.tmp')",
  "  [IO.File]::WriteAllText($first, '')",
  "  Add-Type -AssemblyName Microsoft.VisualBasic",
  "  try { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($first, 'OnlyErrorDialogs', 'SendToRecycleBin') } finally { [IO.File]::Delete($first) }",
  "}",
  "if (Test-Path -LiteralPath $bin) { \"ready|$room|$bin\" } else { 'no-bin' }",
  "} catch { 'failed'; [Console]::Error.WriteLine($_) }",
].join("\n");

interface Bin {
  bin: string;
  /** The most it may hold, in bytes. */
  room: number;
}

async function binOf(fullPath: string): Promise<Bin | FolderRefusal> {
  // Tests run the real code with a folder of their own, laid out like a real bin, so nothing lands in the user's.
  const testBin = process.env.GATHER_TEST_RECYCLE_DIR;
  if (testBin) {
    await mkdir(testBin, { recursive: true });
    return { bin: testBin, room: Infinity };
  }
  return process.platform === "win32" ? findBin(fullPath) : "no-bin";
}

async function findBin(fullPath: string): Promise<Bin | FolderRefusal> {
  let out = "";
  let problem = "";
  // Encoded, as the script has quotes and line breaks a command line would spoil.
  const script = Buffer.from(BIN_SCRIPT, "utf16le").toString("base64");
  const { spawnError } = await collect("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-EncodedCommand", script], {
    timeoutMs: RECYCLE_TIMEOUT_MS,
    input: Buffer.from(JSON.stringify(fullPath), "utf8").toString("base64"),
    onOut: (chunk) => {
      out += chunk.toString("utf8");
    },
    onErr: (chunk) => {
      problem += chunk.toString("utf8");
    },
  });
  if (spawnError) console.error("grabberX: could not start PowerShell to find the Recycle Bin.", spawnError);
  const [answer, room, bin] = (out.trim().split(/\r?\n/).at(-1) ?? "").trim().split("|");
  if (answer === "ready" && bin && Number(room) > 0) return { room: Number(room), bin };
  if (answer === "no-bin") return "no-bin";
  console.error("grabberX: could not find the Recycle Bin.", problem.slice(0, 2000));
  return "failed";
}

async function sizeOf(dir: string): Promise<number> {
  let total = 0;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    total += entry.isDirectory() ? await sizeOf(path) : (await lstat(path)).size;
  }
  return total;
}

/**
 * Moves a whole folder to the Recycle Bin, or leaves it where it is and says why.
 *
 * Windows is not asked to do it: told to recycle something it deletes it for good, and reports success, when a path is
 * longer than 260 characters or the bin has no room. So the app moves the folder into the bin itself, with the
 * record Windows keeps beside it. A rename on one drive either happens whole or not at all, and can't delete anything.
 */
export async function sendFolderToRecycleBin(fullPath: string): Promise<{ ok: true } | { ok: false; reason: FolderRefusal }> {
  const refuse = (reason: FolderRefusal) => ({ ok: false, reason }) as const;
  const info = await lstat(fullPath).catch(() => null);
  if (!info?.isDirectory() || info.isSymbolicLink()) return refuse("failed");
  const found = await binOf(fullPath);
  if (typeof found === "string") return refuse(found);
  try {
    const size = await sizeOf(fullPath);
    if (size >= found.room) return refuse("too-big");
    // The record names the real place, which is where Explorer's own Restore puts it.
    await moveIntoBin(found.bin, fullPath, await realpath(fullPath), size);
    return { ok: true };
  } catch (error) {
    console.error("grabberX: could not move a folder to the Recycle Bin.", error);
    return refuse("failed");
  }
}

/** The record goes first: a folder in the bin without one could not be found again. */
async function moveIntoBin(bin: string, path: string, originalPath: string, size: number): Promise<void> {
  const ext = extname(path);
  let id = newBinId();
  while (await lstat(join(bin, `$R${id}${ext}`)).catch(() => null)) id = newBinId();
  const record = join(bin, `$I${id}${ext}`);
  await writeFile(record, recycleRecord(originalPath, size, new Date()), { flag: "wx" });
  try {
    await retryTransient(() => rename(path, join(bin, `$R${id}${ext}`)), { attempts: 4, delayMs: 200 });
  } catch (error) {
    await unlink(record).catch(() => {});
    throw error;
  }
}

/** Six letters and digits, as Windows uses. */
const newBinId = () => randomBytes(3).toString("hex").toUpperCase();

/**
 * Moves files to the Recycle Bin from the PC itself, for a phone, which has no desktop shell to do it. The same move as
 * a folder's. Returns, in order, whether each path went; one that didn't is still where it was.
 */
export async function sendToRecycleBin(fullPaths: readonly string[]): Promise<boolean[]> {
  if (fullPaths.length === 0) return [];
  // The files of one call are of one account, so they share a drive. A file on another can't be renamed across and stays.
  const found = await binOf(fullPaths[0]!);
  const results: boolean[] = [];
  for (const path of fullPaths) {
    try {
      const info = await lstat(path);
      const fits = typeof found === "object" && info.isFile() && info.size < found.room;
      if (fits) await moveIntoBin(found.bin, path, await realpath(path), info.size);
      results.push(fits);
    } catch (error) {
      console.error("grabberX: could not move a file to the Recycle Bin.", error);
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
 * The bins that can hold a file from this path: the test bin, or each user folder of its drive's `$Recycle.Bin`
 * that this process may read (in practice only the signed-in user's own).
 */
async function binsFor(fullPath: string): Promise<string[]> {
  const testBin = process.env.GATHER_TEST_RECYCLE_DIR;
  if (testBin) return [testBin];
  // Behind a junction or a mounted folder the file was on another drive, and so is the bin it went to.
  const roots = new Set([fullPath, await realPath(fullPath)].map((path) => win32.parse(path).root.toLowerCase()).filter(Boolean));
  const bins: string[] = [];
  for (const root of roots) {
    const top = win32.join(root, "$Recycle.Bin");
    const users = await readdir(top, { withFileTypes: true }).catch(() => []);
    bins.push(...users.filter((entry) => entry.isDirectory()).map((entry) => win32.join(top, entry.name)));
  }
  return bins;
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
 * A path as Windows itself names it. The library may be reached through a link or an old short name (`RUNNER~1`), and
 * the bin records one or the other. What is gone is named after the part of the path that is still there.
 */
async function realPath(fullPath: string): Promise<string> {
  let rest = basename(fullPath);
  for (let dir = dirname(fullPath); ; rest = join(basename(dir), rest), dir = dirname(dir)) {
    const real = await realpath(dir).catch(() => null);
    if (real !== null) return join(real, rest);
    if (dirname(dir) === dir) return fullPath;
  }
}

/** Says whether a record in the bin is of this path. Only one with the same last name is worth a look at the disk. */
async function matcherOf(fullPath: string): Promise<(item: BinItem) => Promise<boolean>> {
  const [key, real] = [pathKey(fullPath), pathKey(await realPath(fullPath))];
  const last = key.slice(key.lastIndexOf("\\") + 1);
  return async ({ originalPath }) => {
    const recorded = pathKey(originalPath);
    if (recorded === key || recorded === real) return true;
    return recorded.endsWith(`\\${last}`) && pathKey(await realPath(originalPath)) === real;
  };
}

/** Puts a folder back where it was, with everything in it. False when it is no longer in the bin or its place is taken. */
export async function restoreFolderFromRecycleBin(fullPath: string): Promise<boolean> {
  const matches = await matcherOf(fullPath);
  const extensions = new Set(["", extname(fullPath).toLowerCase()]);
  let best: BinItem | null = null;
  for (const bin of await binsFor(fullPath)) {
    for (const item of await itemsIn(bin, extensions)) {
      if ((!best || item.deletedAt > best.deletedAt) && (await matches(item))) best = item;
    }
  }
  return best ? putBack(best, fullPath, "folder") : false;
}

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
    const matches = await matcherOf(path);
    let best: BinItem | null = null;
    for (const bin of await binsFor(path)) {
      let items = byBin.get(bin);
      if (!items) byBin.set(bin, (items = await itemsIn(bin, extensions)));
      for (const item of items) {
        if ((!best || item.deletedAt > best.deletedAt) && (await matches(item))) best = item;
      }
    }
    results.push(best ? await putBack(best, path) : false);
  }
  return results;
}

async function putBack(item: BinItem, target: string, kind: "file" | "folder" = "file"): Promise<boolean> {
  const content = await lstat(item.content).catch(() => null);
  // A folder of the same name in the bin is not the media file that is asked for, nor the other way round.
  if (!content || (kind === "file" ? !content.isFile() : !content.isDirectory())) return false;
  if (await lstat(target).catch(() => null)) return false;
  try {
    await mkdir(dirname(target), { recursive: true });
    // Windows may still be looking through what it just put in the bin.
    await retryTransient(() => rename(item.content, target), { attempts: 5, delayMs: 200 });
  } catch (error) {
    console.error("grabberX: could not move something back from the Recycle Bin.", error);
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
