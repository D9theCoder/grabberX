import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests drive the real app on 127.0.0.1:3210. They exist because a page can render
 * fine on the server and still crash in the browser (e.g. a bad promise prop), which neither
 * `npm test` nor `curl` would catch.
 */
// Point E2E_BASE_URL at an already-running server (for example the packaged app) to skip the dev server.
const externalBaseURL = process.env.E2E_BASE_URL;
const baseURL = externalBaseURL ?? "http://127.0.0.1:3210";

export default defineConfig({
  testDir: "./e2e",
  // e2e/packaged drives the Electron app and has its own config (playwright.packaged.config.ts); e2e/mobile.spec.ts
  // needs a production build on spare ports (playwright.mobile.config.ts).
  testIgnore: ["**/packaged/**", "**/mobile.spec.ts", "**/mobile-motion.spec.ts"],
  // A cold Turbopack dev server compiles each route on first request; give that room before failing.
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: true,
  workers: 4,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 2 : 0,
  reporter: "list",
  use: {
    baseURL,
    trace: "on-first-retry",
  },
  // Most specs assert state, not motion, so they run with reduced motion to stay fast and deterministic; motion.spec.ts
  // runs with animations on.
  projects: [
    {
      name: "chromium",
      testIgnore: ["**/packaged/**", "**/mobile.spec.ts", "**/mobile-motion.spec.ts", "**/motion.spec.ts"],
      // PW_ANIMATIONS=1 runs the same specs with animations on, to check that nothing depends on motion being off.
      use: { ...devices["Desktop Chrome"], reducedMotion: process.env.PW_ANIMATIONS ? "no-preference" : "reduce" },
    },
    {
      name: "motion",
      testMatch: "**/motion.spec.ts",
      use: { ...devices["Desktop Chrome"], reducedMotion: "no-preference" },
    },
  ],
  webServer: externalBaseURL
    ? undefined
    : {
        command: "npm run dev",
        url: baseURL,
        reuseExistingServer: !process.env.CI,
        timeout: 120_000,
      },
});
