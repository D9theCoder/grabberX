import { z } from "zod";
import { LSFG_HINTS, LSFG_LABELS, LSFG_VERSIONS } from "./lsfg";
import { isRifeDetail } from "./rife";
import type { RifeDetail } from "./rife";

/** Smooth motion settings, shared by the PC and the phone. An unset option isn't sent, so open-svpflow's default applies. */

export const INTERPOLATION_TARGETS = ["x2", "48", "60", "90", "120", "screen"] as const;
export type InterpolationTarget = (typeof INTERPOLATION_TARGETS)[number];

export const TARGET_LABELS: Record<InterpolationTarget, string> = {
  x2: "Double", "48": "48 fps", "60": "60 fps", "90": "90 fps", "120": "120 fps", screen: "VSync (screen rate)",
};

/** The rate a "screen" target stands for until the screen's own is known. */
const DEFAULT_SCREEN_FPS = 60;

export const INTERPOLATION_PRESETS = ["fast", "balanced", "best"] as const;
export type InterpolationPreset = (typeof INTERPOLATION_PRESETS)[number];
export const PRESET_LABELS: Record<InterpolationPreset, string> = { fast: "Fast", balanced: "Balanced", best: "Best" };

export type OptionValue = number | boolean;
type OptionFilter = "super" | "analyse" | "smooth";

export interface OptionField {
  /** `<filter>.<path in that filter's parameters>`; also the key the value is stored under. */
  id: string;
  group: string;
  label: string;
  hint?: string;
  kind: "choice" | "number" | "toggle";
  choices?: ReadonlyArray<{ value: number; label: string }>;
  min?: number;
  max?: number;
  step?: number;
}

type Choices = ReadonlyArray<[number, string]>;

const toggle = (id: string, group: string, label: string, hint?: string): OptionField =>
  ({ id, group, label, hint, kind: "toggle" });
const number = (
  id: string, group: string, label: string, min: number, max: number, step: number, hint?: string,
): OptionField => ({ id, group, label, hint, kind: "number", min, max, step });
const choice = (id: string, group: string, label: string, choices: Choices, hint?: string): OptionField =>
  ({ id, group, label, hint, kind: "choice", choices: choices.map(([value, text]) => ({ value, label: text })) });

const SEARCH_TYPES: Choices = [[2, "Hexagon"], [3, "Multi-hexagon"], [4, "Exhaustive"]];
const SPEEDUPS: Choices = [[0, "Off"], [1, "Level 1"], [2, "Level 2"], [3, "Level 3"]];

export const ALGORITHMS: ReadonlyArray<{ value: number; label: string; hint: string }> = [
  { value: 1, label: "1 · Sharp, fastest", hint: "Moves pixels from the next frame only. Sharp, with some tearing." },
  { value: 2, label: "2 · Sharp, nearest frame", hint: "Moves pixels from the closest frame. Good for 2D animation." },
  { value: 11, label: "11 · Blended", hint: "Mixes the frame before and the frame after." },
  { value: 13, label: "13 · Fewest artifacts", hint: "Blended and cleaned up, with halos around moving things." },
  { value: 21, label: "21 · Fewer halos", hint: "Also covers what moving things hide and reveal." },
  { value: 22, label: "22 · Fewer halos, variant", hint: "Sits between 21 and 23." },
  { value: 23, label: "23 · Fewest halos", hint: "Also looks at neighbouring frames. Can be less smooth than 21." },
];

export const OPTION_FIELDS: readonly OptionField[] = [
  choice("smooth.algo", "Rendering", "Method", ALGORITHMS.map((a) => [a.value, a.label])),
  toggle("smooth.block", "Rendering", "Move whole blocks", "Only when the graphics card is not used."),
  choice("smooth.cubic", "Rendering", "Motion filtering", [[0, "Bilinear"], [1, "Bicubic"]]),
  toggle("smooth.linear", "Rendering", "Blend in linear light"),
  toggle("smooth.dither", "Rendering", "Dither"),
  number("smooth.dedup", "Rendering", "Skip repeated frames", 0, 20, 0.1, "How different two frames can be and still count as a repeat. 0 is off."),
  toggle("smooth.adaptive", "Rendering", "Adaptive sampling"),
  choice("smooth.fast", "Rendering", "Rendering shortcuts", SPEEDUPS),

  number("smooth.mask.cover", "Masks", "Cover mask strength", 0, 200, 5),
  number("smooth.mask.area", "Masks", "Bad area mask strength", 0, 200, 5, "Hides artifacts, at the cost of smoothness."),
  number("smooth.mask.area_sharp", "Masks", "Bad area mask curve", 0.1, 4, 0.1),
  number("smooth.mask.area_blend", "Masks", "Bad area blend", 0, 1, 0.05),
  toggle("smooth.mask.still", "Masks", "Keep still text steady"),
  number("smooth.mask.still.limit", "Masks", "Still text limit", 0, 32, 0.5),
  number("smooth.mask.still.edge", "Masks", "Still text edge", 0, 64, 1),
  number("smooth.mask.still.tolerance", "Masks", "Still text tolerance", 0, 255, 1),
  toggle("smooth.mask.peel", "Masks", "Lift overlays off the motion"),
  number("smooth.mask.peel.limit", "Masks", "Overlay limit", 0, 64, 0.5),

  choice("smooth.scene.mode", "Scene changes", "Frame pattern",
    [[0, "Every frame in between"], [1, "Keep 1 in 2"], [2, "Keep 2 in 3"], [3, "Automatic"]]),
  toggle("smooth.scene.blend", "Scene changes", "Blend across cuts"),
  toggle("smooth.scene.force13", "Scene changes", "Use method 13 on poor motion"),
  number("smooth.scene.adaptive", "Scene changes", "Automatic pattern code", 0, 333, 1),
  number("smooth.scene.luma", "Scene changes", "Brightness weight", 0, 5, 0.1),
  number("smooth.scene.limits.m1", "Scene changes", "Limit for 1 in 2", 0, 20000, 100),
  number("smooth.scene.limits.m2", "Scene changes", "Limit for 2 in 3", 0, 20000, 100),
  number("smooth.scene.limits.scene", "Scene changes", "Limit for a cut", 0, 40000, 100),
  number("smooth.scene.limits.zero", "Scene changes", "Still block limit", 0, 4000, 10),
  number("smooth.scene.limits.blocks", "Scene changes", "Changed blocks, %", 0, 100, 1),
  number("smooth.scene.limits.blocks13", "Scene changes", "Changed blocks for method 13, %", 0, 100, 1),
  number("smooth.scene.limits.ignore", "Scene changes", "Ignored edge, %", 0, 30, 1),

  // Only these pairs exist, so width and height are one choice. The number is width * 100 + height.
  choice("analyse.block.size", "Motion search", "Block size",
    [[808, "8 × 8"], [1608, "16 × 8"], [1616, "16 × 16"], [3216, "32 × 16"], [3232, "32 × 32"]],
    "Larger is faster and less exact."),
  choice("analyse.block.overlap", "Motion search", "Block overlap", [[0, "None"], [1, "1/8"], [2, "1/4"], [3, "1/2"]]),
  choice("analyse.vectors", "Motion search", "Directions", [[2, "Backward only"], [3, "Both"]], "Backward only works with method 1."),
  number("analyse.main.levels", "Motion search", "Search levels", -3, 5, 1),
  choice("analyse.main.search.type", "Motion search", "Search pattern", SEARCH_TYPES),
  number("analyse.main.search.distance", "Motion search", "Search distance", -32, 32, 1),
  toggle("analyse.main.search.sort", "Motion search", "Sort by best match"),
  toggle("analyse.main.search.satd", "Motion search", "Precise matching", "Very slow."),
  number("analyse.main.search.coarse.width", "Motion search", "Coarse level width", 0, 4096, 10),
  choice("analyse.main.search.coarse.type", "Motion search", "Coarse search pattern", SEARCH_TYPES),
  number("analyse.main.search.coarse.distance", "Motion search", "Coarse search distance", -32, 32, 1),
  toggle("analyse.main.search.coarse.satd", "Motion search", "Coarse precise matching"),
  toggle("analyse.main.search.coarse.trymany", "Motion search", "Try many starting points"),
  number("analyse.main.search.coarse.bad.sad", "Motion search", "Bad match threshold", 0, 20000, 100),
  number("analyse.main.search.coarse.bad.range", "Motion search", "Bad match range", -64, 64, 1),

  number("analyse.main.penalty.lambda", "Motion penalties", "Coherence", 0, 100, 0.5),
  number("analyse.main.penalty.plevel", "Motion penalties", "Coherence per level", 0.5, 4, 0.1),
  number("analyse.main.penalty.lsad", "Motion penalties", "Coherence match limit", 0, 40000, 100),
  number("analyse.main.penalty.pnew", "Motion penalties", "New motion", 0, 256, 1),
  number("analyse.main.penalty.pglobal", "Motion penalties", "Whole-picture motion", 0, 256, 1),
  number("analyse.main.penalty.pzero", "Motion penalties", "No motion", 0, 256, 1),
  number("analyse.main.penalty.pnbour", "Motion penalties", "Neighbour motion", 0, 256, 1),
  number("analyse.main.penalty.prev", "Motion penalties", "Reverse motion", 0, 256, 1),

  number("analyse.refine.thsad", "Refine", "Refine threshold", 0, 4000, 10, "Splits blocks again where the match is worse than this."),
  choice("analyse.refine.search.type", "Refine", "Refine search pattern", SEARCH_TYPES),
  number("analyse.refine.search.distance", "Refine", "Refine search distance", 1, 16, 1),
  toggle("analyse.refine.search.satd", "Refine", "Refine precise matching"),
  number("analyse.refine.penalty.pnew", "Refine", "Refine new motion", 0, 256, 1),

  choice("super.pel", "Accuracy", "Motion precision", [[1, "1 pixel"], [2, "1/2 pixel"], [4, "1/4 pixel"]]),
  choice("super.gpu", "Accuracy", "Draw frames on", [[0, "Processor"], [1, "Graphics card"]]),
  choice("super.scale.up", "Accuracy", "Enlarging filter", [[0, "Bilinear"], [1, "Bicubic"], [2, "Wiener"]]),
  choice("super.scale.down", "Accuracy", "Shrinking filter",
    [[0, "Average"], [1, "Triangle"], [2, "Bilinear"], [3, "Quadratic"], [4, "Cubic"]]),
  toggle("super.full", "Accuracy", "Full-size search level"),
  toggle("super.rc", "Accuracy", "Rate control data"),

  choice("super.fast", "Speed", "Preparation shortcuts", SPEEDUPS),
  choice("analyse.fast", "Speed", "Search shortcuts", SPEEDUPS),
  toggle("analyse.exact", "Speed", "Exact motion search", "Off lets the graphics card search, slightly differently."),
  toggle("analyse.chroma_sad", "Speed", "Match colour too"),
  choice("analyse.stride_sad", "Speed", "Match every", [[1, "Line"], [2, "Second line"]]),
  toggle("analyse.early_exit", "Speed", "Stop at a good match"),
  toggle("analyse.sad_gated_satd", "Speed", "Precise matching only when close"),
  toggle("analyse.mirror", "Speed", "Mirror the backward search"),
  number("analyse.start_level", "Speed", "Starting level", 0, 4, 1),

  choice("smooth.nvof.q", "NVIDIA Optical Flow", "Quality", [[0, "Fast"], [1, "Medium"], [2, "Best"]]),
  choice("smooth.nvof.scale", "NVIDIA Optical Flow", "Measure motion at", [[1, "Full size"], [2, "Half size"]]),
  toggle("smooth.nvof.mirror", "NVIDIA Optical Flow", "Mirror the backward motion"),
  choice("smooth.nvof.fast", "NVIDIA Optical Flow", "Shortcuts", SPEEDUPS),
  number("smooth.nvof.gpuid", "NVIDIA Optical Flow", "Device", 0, 16, 1),

  number("smooth.gpuid", "Graphics card", "Device", 0, 32, 1, "0 picks the first one."),
  number("smooth.gpu_qn", "Graphics card", "Queued frames", 1, 8, 1),

  number("smooth.light.aspect", "Ambient light", "Screen shape", 0.1, 4, 0.01, "Fills the sides with light up to this shape, such as 1.78."),
  number("smooth.light.sar", "Ambient light", "Pixel shape", 0.1, 4, 0.01),
  number("smooth.light.zoom", "Ambient light", "Zoom", 0, 2, 0.05),
  number("smooth.light.lights", "Ambient light", "Lights", 0, 64, 1),
  number("smooth.light.length", "Ambient light", "Light length", 0, 500, 1),
  number("smooth.light.cell", "Ambient light", "Light cell", 0, 16, 0.5),
  number("smooth.light.border", "Ambient light", "Border", 0, 64, 1),
];

export const OPTION_GROUPS: readonly string[] = [...new Set(OPTION_FIELDS.map((field) => field.group))];

const FIELD_IDS = new Set(OPTION_FIELDS.map((field) => field.id));

type Preset = { halfSearch: boolean; values: Record<string, OptionValue> };
type PresetValues = Record<InterpolationPreset, Preset["values"]>;

/** Which device draws the frames: a phone's card has far less to spend, and reads only two frames ahead. */
type SmoothDevice = "pc" | "phone";

// Every frame in between (`scene.mode` 0) rather than the automatic pattern, which repeated a few frames in a hundred on
// 24 fps video, and no fall back to method 13 on busy motion (`scene.force13`), which lost detail where it showed most.
const PLAIN_PATTERN = { "smooth.scene.mode": 0 };
const CAREFUL = { "smooth.algo": 23, ...PLAIN_PATTERN, "smooth.scene.force13": false };
const SHORTCUTS = { "super.fast": 1, "analyse.fast": 1, "smooth.fast": 1 };
const FAST: Preset = { halfSearch: true, values: { "super.gpu": 1, ...SHORTCUTS, "smooth.algo": 13, ...PLAIN_PATTERN } };
const BEST = { "super.gpu": 1, "super.pel": 2, "analyse.block.size": 808 };

export const PRESET_VALUES: Record<InterpolationPreset, Preset> = {
  fast: FAST,
  balanced: { halfSearch: false, values: { "super.gpu": 1, "analyse.block.overlap": 3, "smooth.mask.peel": true, ...CAREFUL } },
  best: { halfSearch: false, values: { ...BEST, "smooth.mask.peel": true, ...CAREFUL } },
};

/**
 * At half size a block of 16 is 32 pixels of the picture, so blocks are smaller or more overlapped, paid for with
 * shortcuts. No `mask.peel`: it waits for 12 frames, more than a phone's player reads ahead.
 */
const PHONE_HALF_VALUES: PresetValues = {
  fast: FAST.values,
  balanced: { "super.gpu": 1, ...SHORTCUTS, "analyse.block.overlap": 3, ...CAREFUL },
  best: { ...BEST, ...SHORTCUTS, ...CAREFUL },
};

/** At full size the small blocks are too slow for a phone. */
const PHONE_FULL_VALUES: PresetValues = {
  fast: FAST.values,
  balanced: { "super.gpu": 1, ...CAREFUL },
  best: { ...BEST, "analyse.block.size": 1616, "analyse.refine.thsad": 200, ...CAREFUL },
};

export const SIZE_LIMITS = ["1080", "1440", "full"] as const;
export type SizeLimit = (typeof SIZE_LIMITS)[number];
export const SIZE_LIMIT_LABELS: Record<SizeLimit, string> = { "1080": "Up to 1080p", "1440": "Up to 1440p", full: "Original" };

/** The size a video is smoothed at: 4K can't be drawn as fast as it plays. Both sides are even, for 4:2:0. */
export function workingSize(limit: SizeLimit, width: number, height: number): { width: number; height: number; scaled: boolean } {
  const short = limit === "full" ? Infinity : Number(limit);
  const scale = Math.min(1, short / Math.min(width, height), (short * 16) / 9 / Math.max(width, height));
  const even = (side: number) => (scale < 1 ? Math.round((side * scale) / 2) * 2 : side - (side % 2));
  return { width: even(width), height: even(height), scaled: scale < 1 };
}

/** Where the motion comes from: open-svpflow's block search, or the NVIDIA card's optical flow. */
export const MOTION_SOURCES = ["search", "nvof"] as const;
export type MotionSource = (typeof MOTION_SOURCES)[number];
export const MOTION_SOURCE_LABELS: Record<MotionSource, string> = { search: "Block search", nvof: "NVIDIA Optical Flow" };

/**
 * All keep up with playback. Settings saved with the retired "rife" or "ema" (ADR-24) read as open-svpflow, so the RIFE
 * of today has a name of its own.
 */
export const ENGINES = ["svpflow", "lsfg", "rife4"] as const;
export type Engine = (typeof ENGINES)[number];
export const ENGINE_LABELS: Record<Engine, string> = { svpflow: "open-svpflow", lsfg: "LSFG", rife4: "RIFE" };

export const LSFG_FLOW_SCALES = [0.25, 0.5, 0.75, 1] as const;

/**
 * A phone's card takes the lighter network at three quarters of the picture; the PC's has time for everything. LSFG 4
 * has no lighter network, so a phone measures its motion on half the picture instead.
 */
export function lsfgQuality(settings: Pick<InterpolationSettings, "lsfgVersion" | "lsfgFlowScale" | "lsfgPerformance">, device: SmoothDevice = "pc") {
  const v4 = settings.lsfgVersion === "4";
  return {
    flowScale: settings.lsfgFlowScale ?? (device === "phone" ? (v4 ? 0.5 : 0.75) : 1),
    performance: !v4 && (settings.lsfgPerformance ?? device === "phone"),
  };
}

type Tree = { [key: string]: unknown };

const isTree = (value: unknown): value is Tree => typeof value === "object" && value !== null && !Array.isArray(value);

function parseObject(text: string): Tree | null {
  try {
    const value: unknown = JSON.parse(text);
    return isTree(value) ? value : null;
  } catch {
    return null;
  }
}

// A stored value that can't be read falls back to its default, so one bad field never loses the rest.
const oneOf = <const T extends readonly string[]>(values: T, fallback: T[number]) =>
  z.enum(values).catch(fallback).default(fallback);
const flag = (fallback: boolean) => z.boolean().catch(fallback).default(fallback);

const extraSchema = z
  .string()
  .max(2000, "That is too long.")
  .refine((text) => text.trim() === "" || parseObject(text) !== null, "Write it as a JSON object, like {\"algo\": 13}.")
  .catch("");

export const interpolationSettingsSchema = z.object({
  engine: oneOf(ENGINES, "svpflow"),
  /** Settings from before LSFG 4 have none, and stay with 3.1. */
  lsfgVersion: oneOf(LSFG_VERSIONS, "3.1"),
  /** Null follows the device: the whole picture on the PC, three quarters on a phone. */
  lsfgFlowScale: z.number().min(0.25).max(1).nullable().catch(null).default(null),
  /** LSFG 3.1's lighter network; 4 has none. Null follows the device: off on the PC, on on a phone. */
  lsfgPerformance: z.boolean().nullable().catch(null).default(null),
  /** Where the user's own Lossless.dll is, when it isn't where Steam or its installer puts it. The PC's only. */
  lsfgDll: z.string().max(500).catch("").default(""),
  /** The largest picture RIFE looks for motion in, by its shorter side. Null leaves it to the device. */
  rifeDetail: z.custom<RifeDetail>(isRifeDetail).nullable().catch(null).default(null),
  /** Makes more frames in slow motion and fewer when sped up. */
  matchSpeed: flag(true),
  motion: oneOf(MOTION_SOURCES, "search"),
  target: oneOf(INTERPOLATION_TARGETS, "60"),
  preset: oneOf(INTERPOLATION_PRESETS, "balanced"),
  size: oneOf(SIZE_LIMITS, "1080"),
  /** Null follows the preset. */
  halfSearch: z.boolean().nullable().catch(null).default(null),
  values: z
    .record(z.string(), z.union([z.number().finite(), z.boolean()]))
    .catch({})
    .default({})
    .transform((values) => Object.fromEntries(Object.entries(values).filter(([id]) => FIELD_IDS.has(id)))),
  extra: z.object({ super: extraSchema, analyse: extraSchema, smooth: extraSchema }).partial().catch({}).default({}),
});

export type InterpolationSettings = z.infer<typeof interpolationSettingsSchema>;

export const DEFAULT_INTERPOLATION: InterpolationSettings = interpolationSettingsSchema.parse({});

function merge(into: Tree, from: Tree): Tree {
  for (const [key, value] of Object.entries(from)) {
    if (key === "__proto__") continue;
    const current = into[key];
    into[key] = isTree(current) && isTree(value) ? merge(current, value) : value;
  }
  return into;
}

function place(tree: Tree, path: readonly string[], value: OptionValue): void {
  let node = tree;
  for (const key of path.slice(0, -1)) {
    // `mask.still` is a switch that becomes an object once one of its numbers is set; a switch that is off stays off.
    if (node[key] === false) return;
    if (!isTree(node[key])) node[key] = {};
    node = node[key] as Tree;
  }
  node[path.at(-1)!] = value;
}

/** A phone's processor can't search 1080p motion as fast as it plays, so it searches at half size unless asked. */
export function phoneHalfSearch(settings: Pick<InterpolationSettings, "halfSearch">): boolean {
  return settings.halfSearch ?? true;
}

/** The preset with the person's own choices on top. */
export function effectiveValues(settings: InterpolationSettings, device: SmoothDevice = "pc"): Record<string, OptionValue> {
  const phone = phoneHalfSearch(settings) ? PHONE_HALF_VALUES : PHONE_FULL_VALUES;
  const preset = device === "pc" ? PRESET_VALUES[settings.preset].values : phone[settings.preset];
  return { ...preset, ...settings.values };
}

interface EngineOptions {
  super: string;
  analyse: string;
  smooth: string;
  halfSearch: boolean;
  nvof: boolean;
}

function targetFps(settings: Pick<InterpolationSettings, "target">, screenFps: number): number {
  return settings.target === "screen" ? screenFps : Number(settings.target);
}

/** Whether there is anything to add: a video already at the target rate plays as it is. */
export function needsInterpolation(settings: Pick<InterpolationSettings, "target">, sourceFps: number, screenFps = DEFAULT_SCREEN_FPS): boolean {
  return settings.target === "x2" || sourceFps < targetFps(settings, screenFps) - 0.5;
}

/** The frame rate a video comes out at: its own when it is already at the target. */
export function outputFps(settings: Pick<InterpolationSettings, "target">, sourceFps: number, screenFps = DEFAULT_SCREEN_FPS): number {
  if (settings.target === "x2") return sourceFps * 2;
  return needsInterpolation(settings, sourceFps, screenFps) ? targetFps(settings, screenFps) : sourceFps;
}

/** The most frames a second of video is given in slow motion: what the PC's encoder and player were tried with. */
export const MAX_SPEED_FPS = 600;

/**
 * The rate to make for a video watched at `speed`, in frames per second of the video, so that the screen gets as many
 * a second as at 1×. Null when the video's own frames are already enough.
 */
export function speedFps(settings: Pick<InterpolationSettings, "target">, sourceFps: number, screenFps: number, speed: number, limit = MAX_SPEED_FPS): number | null {
  const atNormal = settings.target === "x2" ? sourceFps * 2 : targetFps(settings, screenFps);
  const wanted = Math.min(limit, atNormal / speed);
  return wanted > sourceFps + 0.5 ? wanted : null;
}

export const ALGORITHM_CHOICES = [
  { id: "search", label: "Block search", hint: "Plays while it is made." },
  { id: "nvof", label: "NVIDIA Optical Flow", hint: "Plays while it is made, on an NVIDIA card." },
  // The name LSFG 3.1 had while it was the only one, which phones and saved choices still use.
  { id: "lsfg", label: LSFG_LABELS["3.1"], hint: `From your copy of Lossless Scaling. ${LSFG_HINTS["3.1"]}` },
  { id: "lsfg4", label: LSFG_LABELS["4"], hint: `From your copy of Lossless Scaling. ${LSFG_HINTS["4"]}` },
  { id: "rife4", label: ENGINE_LABELS.rife4, hint: "A neural network. Plays while it is made, on a strong graphics card." },
] as const;
export type AlgorithmChoice = (typeof ALGORITHM_CHOICES)[number]["id"];

export function algorithmOf(settings: Pick<InterpolationSettings, "engine" | "motion" | "lsfgVersion">): AlgorithmChoice {
  if (settings.engine === "svpflow") return settings.motion;
  if (settings.engine === "rife4") return "rife4";
  return settings.lsfgVersion === "4" ? "lsfg4" : "lsfg";
}

export function withAlgorithm(settings: InterpolationSettings, choice: AlgorithmChoice): InterpolationSettings {
  if (choice === "search" || choice === "nvof") return { ...settings, engine: "svpflow", motion: choice };
  if (choice === "rife4") return { ...settings, engine: "rife4" };
  return { ...settings, engine: "lsfg", lsfgVersion: choice === "lsfg4" ? "4" : "3.1" };
}

export function methodOf(settings: InterpolationSettings): number {
  return Number(effectiveValues(settings)["smooth.algo"] ?? 13);
}

export function withMethod(settings: InterpolationSettings, method: number): InterpolationSettings {
  return { ...settings, values: { ...settings.values, "smooth.algo": method } };
}

/** `rate` replaces the one the target stands for, as a playback speed does. */
export function engineOptions(
  settings: InterpolationSettings,
  sourceFps: number,
  screenFps = DEFAULT_SCREEN_FPS,
  rate?: { num: number; den: number },
  device: SmoothDevice = "pc",
): EngineOptions {
  const trees: Record<OptionFilter, Tree> = { super: {}, analyse: {}, smooth: {} };
  const values = effectiveValues(settings, device);
  // Field order, so a switch is placed before the numbers that sit under it.
  for (const { id } of OPTION_FIELDS) {
    const value = values[id];
    if (value === undefined) continue;
    const [filter, ...path] = id.split(".");
    place(trees[filter as OptionFilter], path, value);
  }
  const block = trees.analyse.block;
  if (isTree(block) && typeof block.size === "number") {
    const { size, ...rest } = block;
    trees.analyse.block = { ...rest, w: Math.floor(size / 100), h: size % 100 };
  }
  if (trees.analyse.refine !== undefined) trees.analyse.refine = [trees.analyse.refine];

  // A video already at the target or above keeps its own rate: interpolating down would drop frames.
  const target = targetFps(settings, screenFps);
  const own = sourceFps >= target - 0.5 ? { num: 1, den: 1 } : { num: target, den: 1, abs: true };
  trees.smooth.rate = rate ? { num: rate.num, den: rate.den, abs: true } : settings.target === "x2" ? { num: 2, den: 1 } : own;

  for (const filter of ["super", "analyse", "smooth"] as const) {
    const extra = parseObject(settings.extra[filter] ?? "");
    if (extra) merge(trees[filter], extra);
  }
  return {
    super: JSON.stringify(trees.super),
    analyse: JSON.stringify(trees.analyse),
    smooth: JSON.stringify(trees.smooth),
    halfSearch: device === "phone" ? phoneHalfSearch(settings) : (settings.halfSearch ?? PRESET_VALUES[settings.preset].halfSearch),
    nvof: settings.motion === "nvof",
  };
}
