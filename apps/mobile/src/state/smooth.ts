/** Smooth motion on this phone: whether it is on, how it is set, and the players that get it. */
import type { VideoPlayer } from "expo-video";
import { useSyncExternalStore } from "react";
import { ALGORITHM_CHOICES, ALGORITHMS, ENGINE_LABELS, engineOptions, interpolationSettingsSchema, lsfgQuality, methodOf } from "@grabberx/shared/lib/interpolation";
import type { InterpolationSettings } from "@grabberx/shared/lib/interpolation";
import { LSFG_LABELS } from "@grabberx/shared/lib/lsfg";
import { DEFAULT_PHONE_SPEED_LIMIT, PHONE_SPEED_LIMITS } from "@grabberx/shared/lib/phone-smooth";
import { attachSmooth, hasRife, onSmoothTrouble, screenFps, smoothTrouble } from "../../modules/smooth-motion";
import type { SmoothOptions } from "../../modules/smooth-motion";
import { lsfgShaders } from "./lsfg";
import { readDocNow, writeDocNow } from "./storage";
import type { Smooth } from "./storage";

function parseSmooth(text: string | null): Smooth {
  const value = JSON.parse(text ?? "{}") as Partial<Smooth>;
  return {
    on: value.on === true,
    settings: interpolationSettingsSchema.parse(value.settings ?? {}),
    pc: value.pc === true,
    pcMethod: ALGORITHM_CHOICES.find((entry) => entry.id === value.pcMethod)?.id ?? "search",
    speedLimit: PHONE_SPEED_LIMITS.find((limit) => limit === value.speedLimit) ?? DEFAULT_PHONE_SPEED_LIMIT,
    // On unless turned off, also for those who set smooth motion up before there was a choice.
    keepPlayed: value.keepPlayed !== false,
    // Mobile data as well unless chosen otherwise: it is cheap for most, and the video plays sooner without the PC.
    keepPlayedOn: value.keepPlayedOn === "wifi" ? "wifi" : "any",
    // On by default unless the user previously turned phone-smoothed saving off.
    keepPhoneLive: typeof value.keepPhoneLive === "boolean" ? value.keepPhoneLive : value.keepPhone !== "off",
    // Only while plugged in unless chosen otherwise: background re-smoothing is heavy work for the GPU and battery.
    keepPhone: value.keepPhone === "off" || value.keepPhone === "always" ? value.keepPhone : "charging",
    // The PC's copy is usually the better one.
    copyWinner: value.copyWinner === "phone" || value.copyWinner === "newest" ? value.copyWinner : "pc",
  };
}

const loadSmooth = (): Smooth => readDocNow("smooth.json", parseSmooth);
export const defaultSmooth = (): Smooth => parseSmooth(null);
const saveSmooth = (smooth: Smooth) => writeDocNow("smooth.json", JSON.stringify(smooth));

let current: Smooth | null = null;
let playbackSpeed = 1;
const listeners = new Set<() => void>();

function read(): Smooth {
  return (current ??= loadSmooth());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export const useSmooth = () => useSyncExternalStore(subscribe, read);

/** Why this phone leaves the video on screen as it is, for `smoothTroubleLine`. */
export const useSmoothTrouble = () => useSyncExternalStore(onSmoothTrouble, smoothTrouble);

/** Players made before a change keep what they were made with, so the caller drops the waiting ones. */
export function setSmooth(change: Partial<Smooth>) {
  current = { ...read(), ...change };
  saveSmooth(current);
  for (const listener of listeners) listener();
}

/** The viewer's current playback speed, not persisted. Returns whether it changed. */
export function setSmoothSpeed(speed: number): boolean {
  if (playbackSpeed === speed) return false;
  playbackSpeed = speed;
  return true;
}

/** How smooth motion is set now, outside a component. */
export const currentSmooth = (): Smooth => read();

/** The viewer's playback speed now. */
export const smoothPlaybackSpeed = () => playbackSpeed;

/** What VSync stands for here. */
export const screenRateLine = () => `This screen goes up to ${Math.round(screenFps())} Hz.`;

/** Videos come from the PC already smoothed, so the phone does none of it. */
export function smoothsOnPc(): boolean {
  const { on, pc } = read();
  return on && pc;
}

/** Attaches phone-side smoothing to a player unconditionally, ignoring `on`/`pc` (used by the smoothed player pool). */
export function attachPhoneSmooth(player: VideoPlayer) {
  const { settings, speedLimit } = read();
  const speed = settings.matchSpeed ? playbackSpeed : 1;
  const options = optionsOf(settings, speed, speedLimit);
  if (options) attachSmooth(player, options);
}

/**
 * How a video is smoothed into a copy of its own on this phone: as it plays at 1× with the settings now. Null when the
 * settings add no frames.
 */
export function exportOptions(): SmoothOptions | null {
  const { settings, speedLimit } = read();
  return optionsOf(settings, 1, speedLimit);
}

/** What made a copy this phone smoothed itself, as the list of smoothed videos shows it. */
export function phoneMadeWith(): string {
  const { settings } = read();
  const search = ALGORITHMS.find((entry) => entry.value === methodOf(settings))?.label ?? "Smooth motion";
  const method = settings.engine === "rife4" && hasRife() ? ENGINE_LABELS.rife4 : settings.engine === "lsfg" && lsfgShaders(settings.lsfgVersion) ? LSFG_LABELS[settings.lsfgVersion] : search;
  return `${method}, on this phone`;
}

function fractionOf(value: number): { num: number; den: number } {
  return Math.abs(value - Math.round(value)) < 1e-4 ? { num: Math.round(value), den: 1 } : { num: Math.round(value * 1000), den: 1000 };
}

function optionsOf(settings: InterpolationSettings, speed: number, maxFps: number): SmoothOptions | null {
  const cap = Math.round(screenFps());
  const raw = settings.target === "screen" ? cap : Number(settings.target);
  const target = settings.target === "x2" ? 0 : Math.min(raw, cap);
  if (target === 0 && 2 / speed <= 1 + 1e-6) return null;
  const maxShort = settings.size === "full" ? 0 : Number(settings.size);
  const asked = { superOpt: "{}", analyseOpt: "{}", smoothOpt: "{}", halfSearch: false, maxShort, target, speed, maxFps };
  if (settings.engine === "rife4" && hasRife()) return { ...asked, engine: "rife4", rifeDetail: settings.rifeDetail ?? 0 };
  // Until the PC has sent its shaders, open-svpflow stands in.
  const shaders = settings.engine === "lsfg" ? lsfgShaders(settings.lsfgVersion) : null;
  if (shaders) {
    const quality = lsfgQuality(settings, "phone");
    return {
      ...asked,
      engine: "lsfg",
      lsfgShaders: shaders,
      lsfgVersion: settings.lsfgVersion,
      lsfgFlowScale: quality.flowScale,
      lsfgPerformance: quality.performance,
    };
  }
  // The video's rate isn't known yet. The phone's side passes a video through when it is already fast enough.
  const options = engineOptions(settings, 1, undefined, undefined, "phone");
  const smooth = JSON.parse(options.smooth) as { rate?: { num: number; den?: number; abs?: boolean } };
  if (target === 0) {
    if (speed !== 1) smooth.rate = fractionOf(2 / speed);
  } else if (smooth.rate?.abs) {
    smooth.rate = { ...fractionOf(Math.min(maxFps, target / speed)), abs: true };
  }
  return {
    superOpt: options.super,
    analyseOpt: options.analyse,
    smoothOpt: JSON.stringify(smooth),
    halfSearch: options.halfSearch,
    maxShort,
    target,
    speed,
    maxFps,
  };
}
