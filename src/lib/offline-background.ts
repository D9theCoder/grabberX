// Android's Background Fetch, which keeps downloading with the screen off or the app closed.
// `public/m/sw.js` stores what it brings in.
export const BACKGROUND_FETCH_ID = "gather-offline";
/** Fewer copies than this download quickly enough in the page, without a system notification. */
export const BACKGROUND_FETCH_MIN = 25;
export const BACKGROUND_FETCH_LIMIT = 1000;
// Some browsers never settle the call that starts a download; the page then fetches the copies itself.
export const BACKGROUND_START_TIMEOUT_MS = 15_000;
export const BACKGROUND_DONE_MESSAGE = "OFFLINE_BACKGROUND_DONE";

interface BackgroundDownload {
  abort(): Promise<boolean>;
}

export interface BackgroundDownloader {
  fetch(
    id: string,
    requests: string[],
    options: { title: string; icons: { src: string; sizes: string; type: string }[] },
  ): Promise<unknown>;
  get(id: string): Promise<BackgroundDownload | undefined>;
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

async function currentDownload(): Promise<BackgroundDownload | undefined> {
  const downloader = await getBackgroundDownloader();
  return downloader?.get(BACKGROUND_FETCH_ID).catch(() => undefined);
}

export async function backgroundDownloadActive(): Promise<boolean> {
  return (await currentDownload()) !== undefined;
}

export async function stopBackgroundDownload(): Promise<void> {
  await (await currentDownload())?.abort().catch(() => false);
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
 * Hands `queue` (newest first) to the background downloader, as far as `roomBytes` allows.
 * Returns how many copies it now holds; 0 means the page should download them itself.
 */
export async function downloadInBackground(
  queue: readonly { url: string; bytes: number }[],
  roomBytes: number,
): Promise<number> {
  const downloader = await getBackgroundDownloader();
  if (!downloader) return 0;
  try {
    if (await downloader.get(BACKGROUND_FETCH_ID)) return queue.length;
    if (queue.length < BACKGROUND_FETCH_MIN) return 0;
    const urls: string[] = [];
    let bytes = 0;
    for (const entry of queue) {
      bytes += entry.bytes;
      if (bytes > roomBytes || urls.length === BACKGROUND_FETCH_LIMIT) break;
      urls.push(entry.url);
    }
    if (urls.length === 0) return 0;
    const started = downloader.fetch(BACKGROUND_FETCH_ID, urls, {
      title: "Saving offline copies",
      icons: [{ src: "/m-icons/icon-192.png", sizes: "192x192", type: "image/png" }],
    });
    if (await settledInTime(started)) return urls.length;
    // Whatever it did register must not download alongside the page, now or when the call settles later.
    void stopBackgroundDownload();
    void started.then(stopBackgroundDownload, () => {});
    return 0;
  } catch {
    return 0;
  }
}
