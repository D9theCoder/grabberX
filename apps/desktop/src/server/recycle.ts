import "server-only";
import { mkdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";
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

async function moveToTestBin(bin: string, fullPaths: readonly string[]): Promise<boolean[]> {
  await mkdir(bin, { recursive: true });
  return Promise.all(fullPaths.map((path, index) => rename(path, join(bin, `${Date.now()}-${index}-${basename(path)}`)).then(() => true, () => false)));
}
