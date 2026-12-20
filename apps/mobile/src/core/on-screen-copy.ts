/**
 * Which copy on this phone a video in the viewer plays from while it stays on screen.
 *
 * A copy can turn up here while a video plays: the file kept after it was opened for a moment, an offline copy just
 * finished, or a PC smoothed copy just cached. Its address is a new source, and a player given a new source starts it
 * from the beginning, so a video opened for the first time would jump back to the start a couple of seconds in. The
 * copy that was there when the video came on screen is kept instead; the new one is used the next time it is opened.
 *
 * `key` names what the choice was made for: another file, another version of it, or the PC coming or going asks again.
 * A copy that is gone (cleared while the video plays, say) is let go of at once, so the video plays on from the PC or
 * Drive rather than from a file that is no longer there. So is one replaced by another, such as a kept file saved again
 * in another quality, which deletes the one held: `gone` says whether the held copy is still there, and the new one is
 * taken at once, as the video can't play on from a deleted file.
 */
export interface OnScreenCopy {
  key: string;
  copy: string | null;
}

export function onScreenCopy(held: OnScreenCopy | null, key: string, copy: string | null, gone: (copy: string) => boolean = () => false): OnScreenCopy {
  if (held === null || held.key !== key) return { key, copy };
  if (held.copy !== null && copy === null) return { key, copy: null };
  // Asked only when the copy changed, so a check that reads the disk runs seldom.
  if (held.copy !== null && copy !== held.copy && gone(held.copy)) return { key, copy };
  return held;
}
