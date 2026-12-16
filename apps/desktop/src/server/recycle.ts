import "server-only";
import { randomBytes } from "node:crypto";
import { lstat, mkdir, open, readdir, realpath, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, win32 } from "node:path";
import { retryTransient } from "@/server/fs-retry";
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

async function findBin(fullPath: string): Promise<{ room: number; bin: string } | FolderRefusal> {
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
 * Windows is not asked to do it: told to recycle a folder it deletes for good, and reports success, when a path in it
 * is longer than 260 characters or the bin has no room. So the app moves the folder into the bin itself, with the
 * record Windows keeps beside it. A rename on one drive either happens whole or not at all, and can't delete anything.
 */
export async function sendFolderToRecycleBin(fullPath: string): Promise<{ ok: true } | { ok: false; reason: FolderRefusal }> {
  const refuse = (reason: FolderRefusal) => ({ ok: false, reason }) as const;
  const info = await lstat(fullPath).catch(() => null);
  if (!info?.isDirectory() || info.isSymbolicLink()) return refuse("failed");
  let bin = process.env.GATHER_TEST_RECYCLE_DIR;
  let room = Infinity;
  if (!bin) {
    if (process.platform !== "win32") return refuse("no-bin");
    const found = await findBin(fullPath);
    if (typeof found === "string") return refuse(found);
    ({ bin, room } = found);
  }
  try {
    const size = await sizeOf(fullPath);
    if (size >= room) return refuse("too-big");
    if (process.env.GATHER_TEST_RECYCLE_DIR) await mkdir(bin, { recursive: true });
    // The record names the real place, which is where Explorer's own Restore puts it.
    await moveIntoBin(bin, fullPath, await realpath(fullPath), size);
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
 * The test bin is laid out like a real one (`$I` record beside `$R` file), so a restore in a test runs the same code
 * as on Windows.
 */
async function moveToTestBin(bin: string, fullPaths: readonly string[]): Promise<boolean[]> {
  await mkdir(bin, { recursive: true });
  const results: boolean[] = [];
  for (const path of fullPaths) {
    try {
      await moveIntoBin(bin, path, path, (await lstat(path)).size);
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
 * A path as Windows itself names it. The library may be reached through a link or an old short name (`RUNNER~1`), and
 * the bin records one or the other. What is gone is named after the part of the path that is still there.
 */
async function realKey(fullPath: string): Promise<string> {
  let rest = basename(fullPath);
  for (let dir = dirname(fullPath); ; rest = join(basename(dir), rest), dir = dirname(dir)) {
    const real = await realpath(dir).catch(() => null);
    if (real !== null) return pathKey(join(real, rest));
    if (dirname(dir) === dir) return pathKey(fullPath);
  }
}

/** Says whether a record in the bin is of this path. Only one with the same last name is worth a look at the disk. */
async function matcherOf(fullPath: string): Promise<(item: BinItem) => Promise<boolean>> {
  const [key, real] = [pathKey(fullPath), await realKey(fullPath)];
  const last = key.slice(key.lastIndexOf("\\") + 1);
  return async ({ originalPath }) => {
    const recorded = pathKey(originalPath);
    if (recorded === key || recorded === real) return true;
    return recorded.endsWith(`\\${last}`) && (await realKey(originalPath)) === real;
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
