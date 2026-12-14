import { z } from "zod";
import { INTERPOLATION_TARGETS, withAlgorithm } from "@/lib/interpolation";
import type { AlgorithmChoice, InterpolationSettings, InterpolationTarget } from "@/lib/interpolation";
import type { SmoothItem } from "@/lib/smooth-cache";

/** Smooth motion made on the PC for a phone: what the phone asks for, and what the PC answers. */

/** A phone's decoder, and the memory its frames wait in, keep up with no more than this. */
export const PHONE_MAX_SPEED_FPS = 240;

/**
 * As it travels, in the address or in a small JSON body, so every value is text. The algorithm, the frame rate and
 * speed matching are the phone's; everything else is the PC's own Motion settings.
 */
export const phoneSmoothSchema = z.object({
  account: z.string().min(1).max(64),
  path: z.string().min(1).max(1024),
  method: z.enum(["search", "nvof", "lsfg", "rife", "ema"] satisfies AlgorithmChoice[]),
  target: z.enum(INTERPOLATION_TARGETS),
  match: z.enum(["0", "1"]),
  screen: z.string().regex(/^\d{1,4}$/),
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
      /** For RIFE and EMA-VFI, which process a whole video before it plays. Null when it can be streamed. */
      ai: { ready: boolean; item: SmoothItem | null } | null;
    };

export function phoneSmoothSettings(saved: InterpolationSettings, ask: PhoneSmoothAsk): InterpolationSettings {
  return { ...withAlgorithm(saved, ask.method), target: ask.target, matchSpeed: ask.match === "1" };
}

/** A rate the screen can't show isn't worth making, so a faster target stands for the screen's own. */
export function phoneTarget(target: InterpolationTarget, screenFps: number): InterpolationTarget {
  return target !== "x2" && target !== "screen" && Number(target) > screenFps ? "screen" : target;
}

/**
 * The speed the PC is asked to make frames for. RIFE and EMA-VFI make one video, at the rate for 1×, and it is played
 * at any speed, so for them a change of speed asks for nothing new.
 */
export function phoneSmoothSpeed(method: AlgorithmChoice, matchSpeed: boolean, speed: number): number {
  return matchSpeed && (method === "search" || method === "nvof" || method === "lsfg") ? speed : 1;
}
