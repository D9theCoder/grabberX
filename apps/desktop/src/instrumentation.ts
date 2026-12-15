// The first screen comes first. Sharing and offline copies walk the library, read thousands of files and spawn
// ffmpeg, whose first launch alone can hold the event loop for over a second.
const MOBILE_DELAY_MS = 1500;
const OFFLINE_DELAY_MS = 8000;

export async function register(): Promise<void> {
  // Node-only code lives in its own module so the Edge build of this file never sees process.exit.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ listenForShutdown }, { startScheduler }, { startThumbWarmer }] = await Promise.all([
    import("@/server/shutdown-hook"),
    import("@/server/scheduler"),
    import("@/server/thumb-warmer"),
  ]);
  listenForShutdown();
  // The same Node-only hook starts the automatic updates timer. It does nothing while they are off.
  startScheduler();
  // Builds thumbnails in the background so a gallery opens with them cached. It waits before its first pass.
  startThumbWarmer();
  setTimeout(() => {
    // Off unless the user turned on sharing in Settings; then it listens again after a restart.
    void import("@/server/mobile/service").then(({ startMobileIfEnabled }) => startMobileIfEnabled());
  }, MOBILE_DELAY_MS).unref();
  setTimeout(() => {
    // Goes on with a check for updates that closing the app cut off.
    void import("@/server/update-check").then(({ updateChecker }) => updateChecker.resume());
  }, OFFLINE_DELAY_MS).unref();
  setTimeout(() => {
    // Makes the offline copies for paired phones whenever "offline sync" is on; idle otherwise.
    void import("@/server/offline/engine").then(({ startOfflineEngine }) => startOfflineEngine());
  }, OFFLINE_DELAY_MS).unref();
  setTimeout(() => {
    // Removes saved smoothed videos once their time is up.
    void import("@/server/smooth/cache").then(({ startCacheSweeper }) => startCacheSweeper());
  }, OFFLINE_DELAY_MS).unref();
  setTimeout(() => {
    // Experimental Google Drive sync: off by default; does nothing unless enabled in Settings -> Drive.
    void import("@/server/drive/engine").then(({ startDriveEngineIfEnabled }) => startDriveEngineIfEnabled());
  }, OFFLINE_DELAY_MS).unref();
}
