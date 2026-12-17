/** Fired when an account is paused or resumed, so the Library and the Updates menu agree without a reload. */
export const PAUSED_CHANGED_EVENT = "gather-paused-changed";

export function notifyPausedChanged(): void {
  window.dispatchEvent(new Event(PAUSED_CHANGED_EVENT));
}
