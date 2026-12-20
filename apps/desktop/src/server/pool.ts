import "server-only";

/** `task` over every item, at most `limit` at a time, with the results in the items' order. No more start once one fails. */
export async function mapLimit<T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      try {
        results[index] = await task(items[index]!);
      } catch (error) {
        next = items.length;
        throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

/** Runs tasks one after another, so two read-change-write passes never overwrite each other. A failure doesn't stop the line. */
export function serial(): <T>(task: () => Promise<T> | T) => Promise<T> {
  let tail: Promise<unknown> = Promise.resolve();
  return <T>(task: () => Promise<T> | T) => {
    const next = tail.then(task);
    tail = next.catch(() => {});
    return next;
  };
}

/** Sets a key in a map used as a cache, moving it to the newest place and dropping the oldest over `max`. */
export function remember<K, V>(cache: Map<K, V>, key: K, value: V, max: number): V {
  cache.delete(key);
  if (cache.size >= max) cache.delete(cache.keys().next().value!);
  cache.set(key, value);
  return value;
}
