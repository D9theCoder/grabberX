// The first screen comes first. Sharing walks the library and reads thousands of files.
const MOBILE_DELAY_MS = 1500;
const LATER_DELAY_MS = 8000;

export async function register(): Promise<void> {
  // Node-only code lives in its own module so the Edge build of this file never sees process.exit.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const [{ listenForShutdown }, { startScheduler }, { startThumbWarmer }, { startQueueNotice }] = await Promise.all([
    import("@/server/shutdown-hook"),
    import("@/server/scheduler"),
    import("@/server/thumb-warmer"),
    import("@/server/queue-notice"),
  ]);
  listenForShutdown();
  // The same Node-only hook starts the automatic updates timer. It does nothing while they are off.
  startScheduler();
  // Builds thumbnails in the background so a gallery opens with them cached. It waits before its first pass.
  startThumbWarmer();
  // Tells the desktop app how far the downloads the user started are, and when all of them ended.
  startQueueNotice();
  setTimeout(() => {
    // Off unless the user turned on sharing in Settings; then it listens again after a restart.
    void import("@/server/mobile/service").then(({ startMobileIfEnabled }) => startMobileIfEnabled());
  }, MOBILE_DELAY_MS).unref();
  setTimeout(() => {
    // Once: X accounts whose videos an old gallery-dl passed over are read whole by their next update.
    void import("@/server/missed-videos").then(({ lookForMissedTikToks, lookForMissedVideos }) => lookForMissedVideos().then(() => lookForMissedTikToks())).catch((error: unknown) => console.error("grabberX: could not look for missed videos.", error));
  }, MOBILE_DELAY_MS).unref();
  setTimeout(() => {
    // Shows what the last check for updates found, and goes on with one that closing the app cut off.
    void import("@/server/update-check").then(({ updateChecker }) => updateChecker.resume());
  }, LATER_DELAY_MS).unref();
  setTimeout(() => {
    // Deletes the offline copies grabberX used to make for phones by itself. Once it has, this does nothing.
    void import("@/server/offline/settings").then(({ retireAutomaticCopies }) => retireAutomaticCopies()).catch((error: unknown) => console.error("grabberX: could not remove the old offline copies.", error));
  }, LATER_DELAY_MS).unref();
  setTimeout(() => {
    // Files left half written when the app was closed in the middle of saving.
    void import("@/server/stale-temps").then(({ removeStaleTemps }) => removeStaleTemps());
  }, LATER_DELAY_MS).unref();
  setTimeout(() => {
    // Captions a download had noted down when the app was closed in the middle of it.
    const before = Date.now() - process.uptime() * 1000;
    void Promise.all([import("@/server/caption-index"), import("@/server/store")]).then(async ([{ takeCaptionNotes }, { getSettings }]) => takeCaptionNotes((await getSettings()).mediaRoot, { before })).catch((error: unknown) => console.error("grabberX: could not take in the captions left over.", error));
  }, LATER_DELAY_MS).unref();
  setTimeout(() => {
    // Removes saved smoothed videos once their time is up.
    void import("@/server/smooth/cache").then(({ startCacheSweeper }) => startCacheSweeper());
  }, LATER_DELAY_MS).unref();
  setTimeout(() => {
    // Frees the folder of the AI engine this version no longer has. Once it is gone, this does nothing.
    void import("@/server/smooth/retired-engine").then(({ removeRetiredEngine }) => removeRetiredEngine()).catch((error: unknown) => console.error("grabberX: could not remove the old AI engine.", error));
  }, LATER_DELAY_MS).unref();
  setTimeout(() => {
    // Experimental Google Drive sync: off by default; does nothing unless enabled in Settings -> Drive.
    void import("@/server/drive/engine").then(({ startDriveEngineIfEnabled }) => startDriveEngineIfEnabled());
  }, LATER_DELAY_MS).unref();
}
