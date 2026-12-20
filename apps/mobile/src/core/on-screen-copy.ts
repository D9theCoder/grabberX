/**
 * Which copy on this phone a video in the viewer plays from while it stays on screen.
 *
 * A copy can turn up here while a video plays: the file kept after it was opened for a moment, an offline copy just
 * finished, or a PC smoothed copy just cached. Its address is a new source, and a player given a new source starts it
 * from the beginning, so a video opened for the first time would jump back to the start a couple of seconds in. The
 * copy that was there when the video came on screen is kept instead; the new one is used the next time it is opened.
 *
 * `key` names what the choice was made for: another file, another version of it, or the PC coming or going asks again.
 */
export interface OnScreenCopy {
  key: string;
  copy: string | null;
}

export function onScreenCopy(held: OnScreenCopy | null, key: string, copy: string | null): OnScreenCopy {
  return held !== null && held.key === key ? held : { key, copy };
}
