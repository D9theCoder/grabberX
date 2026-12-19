/** Decides how one video in the viewer is smoothed: cached PC copy, live PC smoothing, phone smoothing, or plain. */

export interface VideoSmoothInput {
  /** Native smooth motion module is present on this device. */
  canSmooth: boolean;
  /** User's global smooth motion toggle. */
  smoothOn: boolean;
  /** User's global "Made on" setting: true for PC, false for this phone. */
  madeOnPc: boolean;
  /** PC cannot be reached (detached or offline). */
  away: boolean;
  /** Original video (PC, kept, offline copy, or Drive) can be played. */
  hasPlain: boolean;
  /** Locally cached PC smoothed copy id for this video (null if none or broken). */
  cachedId: string | null;
  /** User explicitly opted in to smooth this cached video again on this phone. */
  phoneOverride: boolean;
}

export interface VideoSmoothPlan {
  /** Play the locally cached PC smoothed copy instead of the original. */
  useCached: boolean;
  /** Ask the PC for its smoothed copy or live stream via `usePcSmooth`. */
  askPc: boolean;
  /** Attach native phone-side smoothing to the player. */
  smoothOnPhone: boolean;
  /** True when the user chose PC, the PC is detached, no cached copy is used, and we fell back to phone smoothing. */
  fallbackToPhone: boolean;
}

export function resolveVideoSmooth({
  canSmooth,
  smoothOn,
  madeOnPc,
  away,
  hasPlain,
  cachedId,
  phoneOverride,
}: VideoSmoothInput): VideoSmoothPlan {
  const hasCached = cachedId !== null;

  if (!canSmooth || !smoothOn) {
    // When smooth is off (or unavailable), still play a cached copy if it is the only playable copy while away.
    return {
      useCached: away && hasCached && !hasPlain,
      askPc: false,
      smoothOnPhone: false,
      fallbackToPhone: false,
    };
  }

  // Always prefer a locally cached smoothed copy by default (no double-smoothing), unless the user opted in to smooth on phone.
  if (hasCached && !phoneOverride) {
    return {
      useCached: true,
      askPc: false,
      smoothOnPhone: false,
      fallbackToPhone: false,
    };
  }

  // User opted in to smooth a cached video again on this phone: prefer original if playable, else smooth the cached copy.
  if (hasCached && phoneOverride) {
    return {
      useCached: !hasPlain,
      askPc: false,
      smoothOnPhone: true,
      fallbackToPhone: false,
    };
  }

  // No cached copy available:
  if (madeOnPc) {
    if (away) {
      // Detached fallback: automatically smooth on this phone when an original can be played.
      return {
        useCached: false,
        askPc: false,
        smoothOnPhone: hasPlain,
        fallbackToPhone: true,
      };
    }
    return {
      useCached: false,
      askPc: hasPlain,
      smoothOnPhone: false,
      fallbackToPhone: false,
    };
  }

  return {
    useCached: false,
    askPc: false,
    smoothOnPhone: hasPlain,
    fallbackToPhone: false,
  };
}
