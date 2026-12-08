/** Asks the app to read everything from disk again: the Refresh button, F5 and the page menu all go through here. */
export const REFRESH_EVENT = "gather-refresh";

export function requestRefresh(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(REFRESH_EVENT));
}

export type SyncScope = "library" | "history" | `account:${string}`;

export function parseSyncScope(value: string | null): SyncScope | null {
  if (value === "library" || value === "history") return value;
  if (value?.startsWith("account:") && value.length > "account:".length) return value as SyncScope;
  return null;
}
