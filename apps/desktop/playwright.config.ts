import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests drive the real app. They exist because a page can render fine on the server and still crash in
 * the browser (e.g. a bad promise prop), which neither `npm test` nor `curl` would catch.
 *
 * The specs create accounts, delete files and save favorites, so the server they start gets its own port and empty
 * temporary folders, never the app on 3210 or the repo's `.gather`.
 */
// Point E2E_BASE_URL at an already-running server (for example the packaged app) to skip the dev server.
const externalBaseURL = process.env.E2E_BASE_URL;
const port = Number(process.env.E2E_PORT ?? 3290);
const baseURL = externalBaseURL ?? `http://127.0.0.1:${port}`;

if (!externalBaseURL) {
  // `??=`: workers load this file again and must see the folders the first load made.
  process.env.GATHER_HOME ??= mkdtempSync(join(tmpdir(), "grabberx-e2e-home-"));
  process.env.GATHER_MEDIA_ROOT ??= mkdtempSync(join(tmpdir(), "grabberx-e2e-media-"));
  // Deleted folders go here, never to the real Recycle Bin.
  process.env.GATHER_TEST_RECYCLE_DIR ??= mkdtempSync(join(tmpdir(), "grabberx-e2e-bin-"));
  // No spec ever reaches Google. Nothing answers here but the stand-in one Drive spec starts.
  process.env.GATHER_DRIVE_API_BASE ??= `http://127.0.0.1:${port + 1}`;
  process.env.GATHER_DRIVE_TOKEN_URL ??= `http://127.0.0.1:${port + 1}/token`;
} else if (!process.env.GATHER_MEDIA_ROOT) {
  throw new Error("Set GATHER_MEDIA_ROOT to the media folder of the server at E2E_BASE_URL.");
}

export default defineConfig({
  testDir: "./e2e",
  // A cold Turbopack dev server compiles each route on first request; give that room before failing.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  use: {
    baseURL,
    trace: "on-first-retry",
    // Headless Chromium hides scrollbars, and with them the most common reason for a page to move sideways.
    launchOptions: { ignoreDefaultArgs: ["--hide-scrollbars"] },
  },
  // The specs assert state, not motion, so they run with reduced motion to stay fast and deterministic.
  projects: [
    {
      name: "chromium",
      // PW_ANIMATIONS=1 runs the same specs with animations on, to check that nothing depends on motion being off.
      use: { ...devices["Desktop Chrome"], reducedMotion: process.env.PW_ANIMATIONS ? "no-preference" : "reduce" },
    },
  ],
  webServer: externalBaseURL
    ? undefined
    : {
        command: `npx --no-install next dev -H 127.0.0.1 -p ${port}`,
        url: baseURL,
        env: { GATHER_PORT: String(port) },
        reuseExistingServer: false,
        timeout: 120_000,
      },
});
