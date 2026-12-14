import { join } from "node:path";
import type { NextConfig } from "next";

// Set rather than inferred: the lockfile and packages/shared are two folders up, and a home folder can hold its own.
const workspaceRoot = join(__dirname, "..", "..");

const nextConfig: NextConfig = {
  // The Electron shell runs .next/standalone/server.js with its own Node, so the packaged app needs no node_modules.
  output: "standalone",
  outputFileTracingRoot: workspaceRoot,
  // AGENTS.md is kept by hand at the repo root; without this `next dev` writes another one in apps/desktop.
  agentRules: false,
  transpilePackages: ["@grabberx/shared"],
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // Loading every page before the first answer only delays the window; there is one user, who opens one page.
  // Next 16.4's saved dev cache can leave `next dev` reloading the page forever after a restart ("HMR hash mismatch",
  // vercel/next.js#100267). Drop the second setting once the installed Next has the fix.
  experimental: { preloadEntriesOnStart: false, turbopackFileSystemCacheForDev: false },
  // The repo root is also the media root. Keep the output file tracer out of the account folders.
  outputFileTracingExcludes: {
    "*": ["../../*/Image/**", "../../*/Video/**", "../../**/*.sqlite3", "../../.gather/**", "./src/**", "./e2e/**", "../../packages/**", "../../docs/**"],
  },
  turbopack: {
    root: workspaceRoot,
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
