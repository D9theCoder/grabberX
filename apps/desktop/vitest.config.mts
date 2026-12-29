import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));
const src = (path: string) => here(`./src/${path}`);

export default defineConfig({
  // The repo root: the suite also covers packages/shared and the Electron shell.
  root: here("../.."),
  resolve: {
    alias: {
      // `server-only` throws outside the Next.js server bundle, so tests swap in an empty module.
      "server-only": src("test/server-only.ts"),
      "@": src(""),
    },
  },
  test: {
    environment: "node",
    // The first import of the server takes a while on a busy PC.
    hookTimeout: 30_000,
    // As long as a rule gets (`holds`): on GitHub's PC the disk can stand still for seconds while other files are tested.
    testTimeout: 20_000,
    // Links are asked of nobody either: nothing listens on that port.
    // Without it the state's default is the real gallery-dl on this PC, and a queued run would ask the real site.
    env: { GATHER_GALLERY_DL: "no-gallery-dl-in-tests.exe", GATHER_LINKS_BASE: "http://127.0.0.1:9" },
    include: ["apps/desktop/src/**/*.test.ts", "packages/shared/src/**/*.test.ts", "electron/**/*.test.ts"],
  },
});
