import { z } from "zod";
import { INTERPOLATION_TARGETS, MAX_SPEED_FPS, withAlgorithm } from "./interpolation";
import type { AlgorithmChoice, InterpolationSettings, InterpolationTarget } from "./interpolation";

/** Smooth motion made on the PC for a phone: what the phone asks for, and what the PC answers. */

/**
 * The choices for the most frames a second of video a phone's slow motion is given. Its screen shows that many times the
 * playback speed: 480 keeps 120 a second on screen down to 0.25×.
 */
export const PHONE_SPEED_LIMITS = [240, 360, 480, 600] as const;
export type PhoneSpeedLimit = (typeof PHONE_SPEED_LIMITS)[number];
export const DEFAULT_PHONE_SPEED_LIMIT: PhoneSpeedLimit = 480;
/** What a phone app from before the setting was given, and still is. */
const UNSAID_SPEED_LIMIT = 240;

// LSFG 4 is a method of its own, not a field beside "lsfg": a PC from before it refuses a method it doesn't know, but
// would leave out a field it doesn't know and answer with 3.1. Today's RIFE isn't "rife", which is the retired one.
const METHODS = ["search", "nvof", "lsfg", "lsfg4", "rife4"] as const satisfies readonly AlgorithmChoice[];
/** A phone app from before the first RIFE and EMA-VFI went still asks for them, and gets the block search. */
const GONE_METHODS = ["rife", "ema"] as const;
const isGone = (method: string): method is (typeof GONE_METHODS)[number] => (GONE_METHODS as readonly string[]).includes(method);

/**
 * As it travels, in the address or in a small JSON body, so every value is text. The algorithm, the frame rate and
 * speed matching are the phone's; everything else is the PC's own Motion settings.
 */
export const phoneSmoothSchema = z.object({
  account: z.string().min(1).max(64),
  path: z.string().min(1).max(1024),
  method: z.enum([...METHODS, ...GONE_METHODS]).transform((method): AlgorithmChoice => (isGone(method) ? "search" : method)),
  target: z.enum(INTERPOLATION_TARGETS),
  match: z.enum(["0", "1"]),
  screen: z.string().regex(/^\d{1,4}$/),
  limit: z.string().regex(/^\d{3}$/).optional(),
});

export type PhoneSmoothAsk = z.infer<typeof phoneSmoothSchema>;

export type PhoneSmoothInfo =
  | { ok: false; error: string }
  | { ok: true; needed: false }
  | {
      ok: true;
      needed: true;
      duration: number;
      /** The saved copy's id, when there is one. */
      saved: string | null;
      /** Older phone apps read this: null says the video can be streamed, as every one can now. */
      ai?: null;
    };

export function phoneSmoothSettings(saved: InterpolationSettings, ask: PhoneSmoothAsk): InterpolationSettings {
  return { ...withAlgorithm(saved, ask.method), target: ask.target, matchSpeed: ask.match === "1" };
}

/** The phone's own limit, within what the PC makes for itself. */
export function phoneSpeedLimit(ask: Pick<PhoneSmoothAsk, "limit">): number {
  return Math.min(Number(ask.limit ?? UNSAID_SPEED_LIMIT), MAX_SPEED_FPS);
}

/** A rate the screen can't show isn't worth making, so a faster target stands for the screen's own. */
export function phoneTarget(target: InterpolationTarget, screenFps: number): InterpolationTarget {
  return target !== "x2" && target !== "screen" && Number(target) > screenFps ? "screen" : target;
}

/** The speed the PC is asked to make frames for. */
export function phoneSmoothSpeed(matchSpeed: boolean, speed: number): number {
  return matchSpeed ? speed : 1;
}
