// Android's Background Fetch, which keeps downloading with the screen off or the app closed.
// `public/m/sw.js` stores what it brings in, and starts the next batch itself when one finishes.
export const BACKGROUND_FETCH_PREFIX = "gather-offline-";
/** One batch. The service worker starts another when it finishes, so this only bounds what one notification covers. */
export const BACKGROUND_FETCH_LIMIT = 300;
// Some browsers never settle the call that starts a download; the page then fetches the copies itself.
export const BACKGROUND_START_TIMEOUT_MS = 15_000;
export const BACKGROUND_DONE_MESSAGE = "OFFLINE_BACKGROUND_DONE";

interface BackgroundDownload {
  id: string;
  downloaded?: number;
  abort(): Promise<boolean>;
}

export interface BackgroundDownloader {
  fetch(
    id: string,
    requests: string[],
    options: { title: string; icons: { src: string; sizes: string; type: string }[]; downloadTotal?: number },
  ): Promise<unknown>;
  get(id: string): Promise<BackgroundDownload | undefined>;
  getIds(): Promise<string[]>;
}

export async function getBackgroundDownloader(): Promise<BackgroundDownloader | null> {
  if (typeof navigator === "undefined" || !navigator.serviceWorker) return null;
  try {
    const registration = await navigator.serviceWorker.getRegistration("/m");
    if (!registration?.active) return null;
    return (registration as unknown as { backgroundFetch?: BackgroundDownloader }).backgroundFetch ?? null;
  } catch {
    return null;
  }
}

async function currentDownloads(downloader?: BackgroundDownloader | null): Promise<BackgroundDownload[]> {
  const source = downloader === undefined ? await getBackgroundDownloader() : downloader;
  if (!source) return [];
  try {
    const ids = (await source.getIds()).filter((id) => id.startsWith(BACKGROUND_FETCH_PREFIX));
    const found = await Promise.all(ids.map((id) => source.get(id).catch(() => undefined)));
    return found.filter((download): download is BackgroundDownload => download !== undefined);
  } catch {
    return [];
  }
}

export async function backgroundDownloadActive(): Promise<boolean> {
  return (await currentDownloads()).length > 0;
}

/** Bytes the running background downloads have brought in so far, or null when none runs or it cannot be read. */
export async function backgroundDownloadedBytes(): Promise<number | null> {
  const downloads = await currentDownloads();
  if (downloads.length === 0) return null;
  return downloads.reduce((sum, download) => sum + (download.downloaded ?? 0), 0);
}

export async function stopBackgroundDownload(): Promise<void> {
  const downloads = await currentDownloads();
  await Promise.all(downloads.map((download) => download.abort().catch(() => false)));
}

/** False when `started` is still pending after the time limit; a rejection is passed on. */
async function settledInTime(started: Promise<unknown>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), BACKGROUND_START_TIMEOUT_MS);
  });
  try {
    return await Promise.race([started.then(() => true), limit]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Hands `queue` (newest first) to the background downloader, up to one batch.
 * Returns how many copies it now holds; 0 means the page should download them itself.
 */
export async function downloadInBackground(queue: readonly { url: string; bytes: number }[]): Promise<number> {
  const downloader = await getBackgroundDownloader();
  if (!downloader) return 0;
  try {
    const running = await currentDownloads(downloader);
    if (running.length > 0) return queue.length;
    const batch = queue.slice(0, BACKGROUND_FETCH_LIMIT);
    if (batch.length === 0) return 0;
    const started = downloader.fetch(
      `${BACKGROUND_FETCH_PREFIX}${Date.now()}`,
      batch.map((entry) => entry.url),
      {
        title: "Saving offline copies",
        icons: [{ src: "/m-icons/icon-192.png", sizes: "192x192", type: "image/png" }],
        downloadTotal: batch.reduce((sum, entry) => sum + entry.bytes, 0),
      },
    );
    if (await settledInTime(started)) return batch.length;
    // Whatever it did register must not download alongside the page, now or when the call settles later.
    void stopBackgroundDownload();
    void started.then(stopBackgroundDownload, () => {});
    return 0;
  } catch {
    return 0;
  }
}
