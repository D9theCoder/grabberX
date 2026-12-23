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

/** The tabs Settings can be opened from, by the name of their route. */
const TAB_NAMES: Record<string, string> = { "(library)": "Library", favorites: "Favorites", download: "Download", offline: "Offline", history: "History", search: "Search" };

let settingsBack = "Back";

/**
 * Opens Settings over the tabs, which stay as they are under it: leaving it, by any way, shows the same screen again.
 * Only from an event: it reads where the app is, to name the way back.
 */
export function openSettings(navigation: Navigation, deeper: boolean): void {
  if (!mayOpen()) return;
  let tab: string | null = null;
  for (let at: Navigation | undefined = navigation; at; at = at.getParent()) {
    const state = at.getState();
    if (state?.type === "tab") tab = state.routes[state.index]?.name ?? null;
  }
  // The name of the tab would promise its first screen.
  settingsBack = (!deeper && tab && TAB_NAMES[tab]) || "Back";
  router.push("/settings");
}

/** What the way back out of Settings is called. */
export const settingsBackLabel = () => settingsBack;

/** `router.push`, but a second press before the first one's screen is there does nothing. */
export function openScreen(...to: Parameters<typeof router.push>): void {
  if (mayOpen()) router.push(...to);
}
