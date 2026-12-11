/** Loads started before anyone asks to see them, by key. Apart from what they load, so it can be tested. */
export interface Preload<T> {
  /** The result once it has arrived, so a view can use it on its first frame. */
  value: T | null;
  /** Null when the load failed. */
  done: Promise<T | null>;
}

export interface Preloader<T> {
  /** Starts the load, or joins the one already under way. Only the most recently wanted few are kept. */
  want: (key: string, load: () => Promise<T>) => Preload<T>;
  find: (key: string) => Preload<T> | undefined;
  clear: () => void;
}

export function createPreloader<T>(kept: number): Preloader<T> {
  const entries = new Map<string, Preload<T>>();

  function start(key: string, load: () => Promise<T>): Preload<T> {
    const entry: Preload<T> = { value: null, done: Promise.resolve(null) };
    entry.done = load().then(
      (value) => (entry.value = value),
      () => {
        // Forgotten, so the next ask tries again.
        if (entries.get(key) === entry) entries.delete(key);
        return null;
      },
    );
    return entry;
  }

  return {
    want(key, load) {
      const entry = entries.get(key) ?? start(key, load);
      // Put back last: a Map keeps the order things were added in, so the first is the longest unwanted.
      entries.delete(key);
      entries.set(key, entry);
      for (const oldest of entries.keys()) {
        if (entries.size <= kept) break;
        entries.delete(oldest);
      }
      return entry;
    },
    find: (key) => entries.get(key),
    clear: () => entries.clear(),
  };
}
