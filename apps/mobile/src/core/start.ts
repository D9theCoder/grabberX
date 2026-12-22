/** What the app's start waits for, so that nothing that hangs or fails leaves it on an empty screen. */

/**
 * How long the start waits for what only makes the first screen fuller: what is on Google Drive, this phone's own
 * downloads and the names of its saved files. Each of them shows by itself when it comes later.
 */
export const START_EXTRA_MS = 2500;

/** What `work` gives, or `fallback` when it fails or takes longer than `ms`. Work that is late goes on, unheard. */
export function within<T>(work: () => Promise<T>, ms: number, fallback: T, what: string): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      console.warn(`Starting without ${what}, which takes too long.`);
      resolve(fallback);
    }, ms);
    const end = (value: T) => {
      clearTimeout(timer);
      resolve(value);
    };
    // Called inside the promise, so one that throws at once is caught like the rest.
    new Promise<T>((done) => done(work())).then(end, (error: unknown) => {
      console.warn(`Starting without ${what}.`, error);
      end(fallback);
    });
  });
}
