/**
 * How the PC draws Liquid Glass, as far as the kit can be told (docs/DESIGN.md §2.1). Strengths are percentages of the
 * kit's own look, so the standard settings leave every piece of glass as the kit made it.
 */
import { z } from "zod";

/** Cookie, not localStorage: the server draws the settings page with the saved values already in place. */
export const GLASS_COOKIE = "gather-glass";

export const GLASS_BENDS = [
  { value: "rim", label: "Rim" },
  { value: "bezel", label: "Bezel" },
  { value: "radial", label: "Radial" },
] as const;

/** What the glass is made of, on both apps. The phone has its own port of each (`apps/mobile/modules/liquid-glass`). */
export const GLASS_SURFACES = [
  { value: "hybrid", label: "Hybrid" },
  { value: "liquid", label: "Liquid" },
  { value: "frosted", label: "Frosted" },
] as const;

/** How fast what opens and shuts moves (the kit's `setGlassTempo`). `quick` is the same motion, played faster. */
export const GLASS_TEMPOS = [
  { value: "default", label: "Standard" },
  { value: "quick", label: "Quick" },
] as const;

const percent = (max: number, standard: number) => z.number().min(0).max(max).catch(standard);
const toggle = (standard: boolean) => z.boolean().catch(standard);

const schema = z.object({
  surface: z.enum(["hybrid", "liquid", "frosted"]).catch("hybrid"),
  /** 0 is solid, 50 the kit's own, 100 fully clear. */
  transparency: percent(100, 50),
  /** Hybrid and Frosted: how blurred what shows through is, as a share of the kit's own frost. */
  frost: percent(200, 100),
  /** Hybrid and Frosted: how far in from the rim the bend reaches. */
  edge: percent(200, 100),
  /** Liquid: blur added to what shows through, in px. */
  blur: percent(20, 0),
  bend: percent(200, 100),
  /** Liquid. */
  bendStyle: z.enum(["rim", "bezel", "radial"]).catch("rim"),
  /** Colour split added at the rim. */
  fringe: percent(100, 0),
  magnify: percent(100, 0),
  saturation: percent(200, 100),
  shine: percent(200, 100),
  shadow: percent(200, 100),
  tint: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().catch(null),
  pointerLight: toggle(true),
  stretch: toggle(true),
  merge: toggle(true),
  tempo: z.enum(["default", "quick"]).catch("default"),
  /**
   * Holds glass to 60 to 90 frames a second, in even steps of the screen's own rate. It has a name of its own because every
   * cookie from before it says `highRefresh: false`, which nobody chose.
   */
  limitFrames: toggle(false),
  /** Nearly solid glass while Windows' Transparency effects are off. Only for who asks: many turn them off for the sake of Windows alone. */
  followSystem: toggle(false),
  /** Tells settings saved since `followSystem` starts off from those before, whose "on" nobody chose. */
  version: z.literal(2).catch(2),
});

export type GlassSettings = z.infer<typeof schema>;

export const STANDARD_GLASS: GlassSettings = schema.parse({});

/** Hybrid and Frosted have a tone, a frost and an edge of their own (the kit's `face`). Liquid is clear, with a tint. */
export const hasFace = (surface: GlassSettings["surface"]) => surface !== "liquid";

/** Shortcuts for how see-through the glass is. They leave every other setting alone. */
export const GLASS_STYLES = [
  { value: "standard", label: "Standard", transparency: 50, blur: 0, frost: 100 },
  { value: "clear", label: "Clear", transparency: 90, blur: 0, frost: 0 },
  { value: "soft", label: "Soft", transparency: 35, blur: 12, frost: 160 },
] as const;

/** The shortcut these settings amount to, or "" when they match none. */
export function glassStyleOf({ surface, transparency, blur, frost }: GlassSettings): string {
  const same = (style: (typeof GLASS_STYLES)[number]) => (hasFace(surface) ? style.frost === frost : style.blur === blur);
  return GLASS_STYLES.find((style) => style.transparency === transparency && same(style))?.value ?? "";
}

export function parseGlassSettings(text: string | null | undefined): GlassSettings {
  if (!text) return STANDARD_GLASS;
  try {
    const saved: unknown = JSON.parse(text.startsWith("%") ? decodeURIComponent(text) : text);
    const read = schema.parse(saved);
    const settings = (saved as Partial<GlassSettings>).version === undefined ? { ...read, followSystem: false } : read;
    if ((saved as Partial<GlassSettings>).surface !== undefined) return settings;
    // Saved before there was hybrid glass: the style that was chosen is the same style there.
    const style = GLASS_STYLES.find((entry) => entry.value === glassStyleOf({ ...settings, surface: "liquid" }));
    return { ...settings, frost: style?.frost ?? settings.frost };
  } catch {
    return STANDARD_GLASS;
  }
}

/** What the user chose, or for someone who asked the system for less transparency, the same glass more solid and more blurred. */
export function calmGlass(settings: GlassSettings, reduced: boolean): GlassSettings {
  if (!reduced || !settings.followSystem) return settings;
  return { ...settings, transparency: Math.min(settings.transparency, 10), frost: Math.max(settings.frost, 160), blur: Math.max(settings.blur, 12) };
}

/** Lengths in px, colours 0 to 1. The kit shows a light `l` behind the glass as `lift + l * (gain - curve * l)`. */
export interface GlassFace {
  dark: boolean;
  gamma: number;
  lift: number;
  gain: number;
  curve: number;
  saturation: number;
  /** How deep the rim bends, and by what share of the glass's shorter half. */
  bezel: number;
  pull: number;
  shine: number;
  sheen: number;
  follow?: number;
  kitLight?: number;
  /** Under 1 it is going over into the glass of what opens out of it. */
  share?: number;
  frost?: number;
  split?: number;
  tint?: { color: [number, number, number]; alpha: number };
  shadow: { y: number; sigma: number; alpha: number };
}

/** The parts of one piece of glass, as the kit's engine is about to draw it, that the settings change. */
export interface GlassFrame {
  hx: number;
  hy: number;
  shadow: number;
  cursorLight: boolean;
  pointerLight?: boolean;
  tune?: { rim?: number; fresnel?: number; inner?: number; reflection?: number; caustic?: number; saturation?: number };
  /** A line on the very edge. */
  outline?: { color: [number, number, number]; alpha: number; width: number };
  /** Absent on tinted glass, which is painted rather than seen through. */
  refraction?: {
    refract: number;
    magnify: number;
    dispersion: number;
    frost: number;
    /** Whether a lens draws what lies on it too, as a knob or a tab's lens does. */
    front?: boolean;
    blur?: number;
    radial?: number;
    bezel?: { depth: number; bend: number; zoom?: number; split?: number; shine?: number };
  };
  /** The light round the edge of what opens over the page. */
  frame?: { shine: number; sheen: number };
  /** The colour of its tint. */
  color?: readonly number[];
  /** Hybrid and Frosted glass: it has its own tone, frost, bend, light and shadow, in place of most of the rest here. */
  face?: GlassFace;
  /** The panel of an open menu. */
  blob?: { material?: { frost: number; blur: number; saturation?: number; color?: [number, number, number] } };
}

/**
 * What is left of the kit's shading on light Liquid glass. The kit gives glass its depth by darkening it, inside the rim and from
 * the top down, which on a white page can only turn white into grey. So a thin line draws the edge there instead: its opacity and width, px.
 * The phone has the same numbers (LIGHT_SHADE in GlassLens.kt).
 */
export const LIGHT_SHADE = { reflection: 0, inner: 0.2, line: 0.1, lineWidth: 0.75 };

const isLight = ([r, g, b]: readonly number[]) => 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.5;

/** Liquid glass on a dark page, as the phone has it. The kit's own is black, which stands out from the greys of every other control. */
export const LIQUID_DARK = "#2c2c2e";

/** The kit's own frost, on a face that names none. */
const KIT_FROST = 10;

const mix = (from: number, to: number, share: number) => (share === 0 ? from : share === 1 ? to : from + (to - from) * share);

/** What solid glass shows: white, or the grey of the kit's own dark panels. */
const SOLID = { light: 1, dark: 0.2 };
/**
 * How much of hybrid glass the user's tint covers, at the standard transparency and when solid. It lies over a glass that
 * stays light on a light page and dark on a dark one, and thin enough that the page's own text reads on any colour.
 */
const TINT_COVER = { standard: 0.35, solid: 0.5 };

type Rgb = [number, number, number];

export const rgbOf = (hex: string) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as Rgb;

function tuneFace(face: GlassFace, settings: GlassSettings, dye: { color: Rgb; alpha: number } | undefined, cover: (own: number) => number): GlassFace {
  const thinned = Math.max(0, (settings.transparency - 50) / 50);
  const filled = Math.max(0, (50 - settings.transparency) / 50);
  const tone = (own: number, clear: number, solid: number) => mix(mix(own, clear, thinned), solid, filled);
  return {
    ...face,
    gamma: mix(face.gamma, 1, thinned),
    lift: tone(face.lift, 0, face.dark ? SOLID.dark : SOLID.light),
    gain: tone(face.gain, 1, 0),
    curve: tone(face.curve, 0, 0),
    saturation: tone(face.saturation, 1, 0) * (settings.saturation / 100),
    // Liquid's own setting for it is Blur: there only the panels that open over the page have a face.
    frost: (face.frost ?? KIT_FROST) * (settings.frost / 100) + (hasFace(settings.surface) ? 0 : settings.blur),
    bezel: face.bezel * (settings.edge / 100),
    pull: face.pull * (settings.bend / 100),
    split: settings.fringe ? (face.split ?? 0) + settings.fringe / 200 : face.split,
    shine: face.shine * (settings.shine / 100),
    sheen: face.sheen * (settings.shine / 100),
    follow: settings.pointerLight ? face.follow : 0,
    kitLight: face.kitLight === undefined ? undefined : cover(face.kitLight),
    tint: dye ?? face.tint,
    shadow: { ...face.shadow, alpha: face.shadow.alpha * (settings.shadow / 100) },
  };
}

export function tuneGlass<Frame extends GlassFrame>(frame: Frame, settings: GlassSettings): Frame {
  const { transparency } = settings;
  const faced = hasFace(settings.surface);
  const bendStyle = faced ? "rim" : settings.bendStyle;
  const blurred = (own: number) => (faced ? own * (settings.frost / 100) : own + settings.blur);
  const bend = settings.bend / 100;
  const fringe = settings.fringe / 100;
  const saturation = settings.saturation / 100;
  const shine = settings.shine / 100;
  // From 50 towards 100 a piece's own tint thins to nothing; towards 0 it fills in.
  const cover = (own: number) =>
    transparency >= 50 ? own * ((100 - transparency) / 50) : own + (1 - own) * ((50 - transparency) / 50);
  const shined = (own = 1) => own * shine;
  const { tune } = frame;

  const next: GlassFrame = {
    ...frame,
    shadow: frame.shadow * (settings.shadow / 100),
    cursorLight: frame.cursorLight && settings.pointerLight,
    pointerLight: settings.pointerLight ? frame.pointerLight : false,
    tune: {
      ...tune,
      rim: shined(tune?.rim),
      fresnel: shined(tune?.fresnel),
      reflection: shined(tune?.reflection),
      caustic: shined(tune?.caustic),
      saturation: (tune?.saturation ?? 1) * saturation,
    },
  };

  if (!faced && frame.refraction?.front === false && frame.color && isLight(frame.color)) {
    next.tune!.reflection! *= LIGHT_SHADE.reflection;
    next.tune!.inner = (tune?.inner ?? 1) * LIGHT_SHADE.inner;
    next.outline ??= { color: [0, 0, 0], alpha: LIGHT_SHADE.line, width: LIGHT_SHADE.lineWidth };
  }

  // The kit's button with a list in it takes no colour on a dark page but black, and turns from it into the list's.
  if (!faced && "blob" in frame && frame.color && !isLight(frame.color)) {
    const least = rgbOf(LIQUID_DARK);
    next.color = frame.color.map((part, at) => Math.max(part, least[at]!));
  }

  if (frame.frame) next.frame = { ...frame.frame, shine: frame.frame.shine * shine, sheen: frame.frame.sheen * shine };

  const dye = (faced || frame.face) && settings.tint ? { color: rgbOf(settings.tint), alpha: transparency >= 50 ? cover(TINT_COVER.standard) : mix(TINT_COVER.standard, TINT_COVER.solid, (50 - transparency) / 50) } : undefined;
  const dyed = (color: readonly number[]) => (dye ? (color.map((part, at) => mix(part, dye.color[at]!, dye.alpha)) as Rgb) : color);
  const face = frame.face && tuneFace(frame.face, settings, dye, cover);
  if (face) next.face = face;

  const own = frame.refraction;
  if (own && face && (face.share ?? 1) >= 1) {
    // All of it is the face. What is left here is the frost the kit works out ahead for large glass, and the magnifying.
    next.refraction = { ...own, blur: face.frost, magnify: own.magnify + settings.magnify / 250 };
  } else if (own) {
    const refraction = {
      ...own,
      // A clear moving lens over a Hybrid glass track starts at frost 0 with no flat tint colour of its own;
      // filling it to 1 at transparency 0 would paint the lens black over the white track.
      frost: faced && own.frost === 0 ? 0 : cover(own.frost),
      blur: blurred(own.blur ?? 0),
      refract: own.refract * bend,
      dispersion: own.dispersion + fringe,
      magnify: own.magnify + settings.magnify / 250,
      radial: own.radial === undefined ? undefined : own.radial * bend,
      bezel: own.bezel && { ...own.bezel, bend: own.bezel.bend * bend },
    };
    if (bendStyle === "radial") {
      // The kit's radial bend is a share of the window, made for a large card: on a button it needs scaling down.
      refraction.radial = 0.065 * bend * Math.min(1, Math.min(frame.hx, frame.hy) / 100);
      refraction.bezel = undefined;
    }
    if (bendStyle === "bezel") {
      // A bevel as the kit draws one, 36px at most, with its line of light so it reads as a bevel.
      const depth = Math.min(0.8 * Math.min(frame.hx, frame.hy), 36);
      refraction.bezel = { depth, bend: 1.5 * depth * bend, split: 0.12 + 0.2 * fringe, shine: Math.min(1, 0.6 * shine) };
      refraction.radial = undefined;
    }
    next.refraction = refraction;
  }

  // What opens over the page has no face, so the tint goes into its own colour.
  if (dye && own && frame.color && (frame.blob?.material || frame.frame)) next.color = dyed(frame.color);

  const panel = frame.blob?.material;
  if (panel) {
    const saturated = (panel.saturation ?? 1) * saturation;
    const material = { ...panel, frost: cover(panel.frost), blur: blurred(panel.blur), saturation: saturated, ...(dye && { color: dyed(panel.color ?? frame.color ?? dye.color) as Rgb }) };
    next.blob = { ...frame.blob, material };
  }

  return next as Frame;
}
