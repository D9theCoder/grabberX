/** What else is being saved, besides what the engines save, so it goes on with the app off the screen (`saving.ts`). */
import type { Work } from "../core/background";

const reads = new Set<() => Work | null>();

/** `read` is asked every few seconds while the app is off the screen; null is nothing. */
export function addWork(read: () => Work | null): () => void {
  reads.add(read);
  return () => void reads.delete(read);
}

export const otherWorks = (): Work[] => [...reads].map((read) => read()).filter((work) => work !== null);

/** Does `job`, which goes on when the app leaves the screen meanwhile. `line` says how far it is. */
export async function asWork<T>(line: () => string, job: () => Promise<T>): Promise<T> {
  const done = addWork(() => ({ working: true, line: line() }));
  try {
    return await job();
  } finally {
    done();
  }
}
