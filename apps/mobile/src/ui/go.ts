import { router } from "expo-router";

/**
 * Longer than the second tap of a double tap takes, shorter than anyone needs to choose something on a new screen. A
 * press still lands on the old screen while the new one comes in, and the stack would then hold the new one twice.
 */
const ONE_PRESS_MS = 500;

let openedAt = 0;

/** Whether a screen may open now, which also counts as opening one. For what has to happen only with the push. */
export function mayOpen(): boolean {
  const now = Date.now();
  if (now - openedAt < ONE_PRESS_MS && now >= openedAt) return false;
  openedAt = now;
  return true;
}

interface Navigation {
  getParent(): Navigation | undefined;
  getState(): { type?: string; index: number; routes: readonly { name: string }[] } | undefined;
}

/** The tabs Settings can be opened from, by the name of their route. It is one of the Library's own screens. */
const TAB_NAMES: Record<string, string> = { favorites: "Favorites", download: "Download", offline: "Offline", history: "History", search: "Search" };

let settingsFrom: { tab: string | null; label: string } = { tab: null, label: "Library" };

/** Opens Settings, and remembers the tab in front, for leaving it. Only from an event: it reads where the app is. */
export function openSettings(navigation: Navigation, deeper: boolean): void {
  if (!mayOpen()) return;
  let tab: string | null = null;
  for (let at: Navigation | undefined = navigation; at; at = at.getParent()) {
    const state = at.getState();
    if (state?.type === "tab") tab = state.routes[state.index]?.name ?? null;
  }
  const name = tab ? TAB_NAMES[tab] : undefined;
  settingsFrom = name ? { tab, label: name } : { tab: null, label: deeper ? "Back" : "Library" };
  // The Library may not have been open yet; its first screen goes under Settings.
  router.push("/settings", { withAnchor: true });
}

export const settingsOrigin = () => settingsFrom;

/** `router.push`, but a second press before the first one's screen is there does nothing. */
export function openScreen(...to: Parameters<typeof router.push>): void {
  if (mayOpen()) router.push(...to);
}
