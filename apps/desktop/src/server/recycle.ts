import "server-only";
import { spawn } from "node:child_process";
import { mkdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";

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
export function sendToRecycleBin(fullPaths: readonly string[]): Promise<boolean[]> {
  if (fullPaths.length === 0) return Promise.resolve([]);
  // End-to-end tests run the real server; this keeps their deletes out of the user's Recycle Bin.
  const testBin = process.env.GATHER_TEST_RECYCLE_DIR;
  if (testBin) return moveToTestBin(testBin, fullPaths);
  return new Promise((resolve) => {
    const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", SCRIPT], {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let out = "";
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const lines = out.split(/\r?\n/).map((line) => line.trim()).filter((line) => line === "ok" || line === "fail");
      resolve(fullPaths.map((_, index) => lines[index] === "ok"));
    };
    const timer = setTimeout(() => {
      child.kill();
      finish();
    }, RECYCLE_TIMEOUT_MS);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      out += chunk;
    });
    child.on("error", (error) => {
      console.error("grabberX: could not start PowerShell to recycle files.", error);
      finish();
    });
    child.on("close", finish);
    child.stdin.end(Buffer.from(JSON.stringify(fullPaths), "utf8").toString("base64"));
  });
}

async function moveToTestBin(bin: string, fullPaths: readonly string[]): Promise<boolean[]> {
  await mkdir(bin, { recursive: true });
  return Promise.all(
    fullPaths.map((path, index) =>
      rename(path, join(bin, `${Date.now()}-${index}-${basename(path)}`)).then(
        () => true,
        () => false,
      ),
    ),
  );
}
