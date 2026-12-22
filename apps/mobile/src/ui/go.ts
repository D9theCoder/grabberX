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

/** `router.push`, but a second press before the first one's screen is there does nothing. */
export function openScreen(...to: Parameters<typeof router.push>): void {
  if (mayOpen()) router.push(...to);
}
