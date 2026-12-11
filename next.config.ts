import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The Electron shell runs .next/standalone/server.js with its own Node, so the packaged app needs no node_modules.
  output: "standalone",
  typescript: { tsconfigPath: "tsconfig.build.json" },
  // Loading every page before the first answer only delays the window; there is one user, who opens one page.
  experimental: { preloadEntriesOnStart: false },
  // The repo root is also the media root. Keep the output file tracer out of the account folders.
  outputFileTracingExcludes: {
    "*": ["./*/Image/**", "./*/Video/**", "./**/*.sqlite3", "./.gather/**", "./src/**", "./docs/**", "./e2e/**"],
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
  async headers() {
    return [
      {
        source: "/m/sw.js",
        headers: [
          { key: "Service-Worker-Allowed", value: "/m" },
          { key: "Cache-Control", value: "no-cache" },
        ],
      },
    ];
  },
};

export default nextConfig;
