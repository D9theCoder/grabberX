import "server-only";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isPackaged } from "@/server/env";

const found = new Map<string, string>();

/**
 * The repo root, where a run from source keeps its media, `.gather` and `build/`. Next can be started from the root or
 * from apps/desktop, so this looks upward for the workspace's package.json instead of trusting the current folder.
 */
export function devRoot(): string {
  if (isPackaged()) throw new Error("The packaged app has no development folder.");
  const start = /*turbopackIgnore: true*/ process.cwd();
  let root = found.get(start);
  if (root === undefined) {
    root = workspaceAbove(start) ?? start;
    found.set(start, root);
  }
  return root;
}

function workspaceAbove(start: string): string | null {
  for (let dir = start; ; dir = dirname(dir)) {
    try {
      const manifest = readFileSync(/*turbopackIgnore: true*/ join(/*turbopackIgnore: true*/ dir, "package.json"), "utf8");
      if ((JSON.parse(manifest) as { workspaces?: unknown }).workspaces !== undefined) return dir;
    } catch {
      /* no package.json here, or one that is not ours to read */
    }
    if (dirname(dir) === dir) return null;
  }
}
