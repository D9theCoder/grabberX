import "server-only";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { devRoot } from "@/server/dev-root";
import { envRife, isPackaged } from "@/server/env";
import { gatherHome } from "@/server/store";

export const RIFE_HELPER = process.platform === "win32" ? "grabberx-neural.exe" : "grabberx-neural";

/** The folder with `grabberx-neural`, which holds the network and its weights, or null when this build has none. */
export function rifeToolsDir(): string | null {
  const dir = envRife() ?? (isPackaged() ? null : join(/*turbopackIgnore: true*/ devRoot(), "build", "neural", "bin"));
  return dir !== null && existsSync(join(/*turbopackIgnore: true*/ dir, RIFE_HELPER)) ? dir : null;
}

/** What this card's driver made of RIFE's programs, a few MB. Without it every start takes seconds longer. */
export const rifeCacheFile = () => join(gatherHome(), "rife-programs.bin");
