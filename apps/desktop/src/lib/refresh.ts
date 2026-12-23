/** Asks the app to read everything from disk again: the Refresh button, F5 and the page menu all go through here. */
export const REFRESH_EVENT = "gather-refresh";

export function requestRefresh(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(REFRESH_EVENT));
}

/**
 * Which versions an open page reloads for: each new one once, and once more when that reload brought back something
 * else, as it may have read the disk before the change was done. Never more, or a page that can't reach a version would
 * reload for ever.
 */
export function createReloadGate(rendered: string) {
  let asked = rendered;
  let retried: string | null = null;
  return {
    /** Whether to reload for `next`; saying yes counts as asking for it. */
    take(next: string, shown: string): boolean {
      if (next === shown || next === asked) return false;
      asked = next;
      return true;
    },
    /** Some time after a reload for `next`: whether to look again, which lets it be taken one more time. */
    retry(next: string, shown: string): boolean {
      if (shown === next || asked !== next || retried === next) return false;
      retried = next;
      asked = shown;
      return true;
    },
  };
}

export type SyncScope = "library" | "history" | `account:${string}`;

export function parseSyncScope(value: string | null): SyncScope | null {
  if (value === "library" || value === "history") return value;
  if (value?.startsWith("account:") && value.length > "account:".length) return value as SyncScope;
  return null;
}
