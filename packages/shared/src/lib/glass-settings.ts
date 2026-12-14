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

const percent = (max: number, standard: number) => z.number().min(0).max(max).catch(standard);

const schema = z.object({
  /** 0 is solid, 50 the kit's own, 100 fully clear. */
  transparency: percent(100, 50),
  /** Blur added to what shows through, in px. */
  blur: percent(20, 0),
  bend: percent(200, 100),
  bendStyle: z.enum(["rim", "bezel", "radial"]).catch("rim"),
  /** Colour split added at the rim. */
  fringe: percent(100, 0),
  magnify: percent(100, 0),
  saturation: percent(200, 100),
  shine: percent(200, 100),
  shadow: percent(200, 100),
  tint: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .nullable()
    .catch(null),
  pointerLight: z.boolean().catch(true),
  stretch: z.boolean().catch(true),
  merge: z.boolean().catch(true),
  /** Uncaps glass animation frame rate to match high-refresh displays (off = ~60 fps cap). */
  highRefresh: z.boolean().catch(false),
});

export type GlassSettings = z.infer<typeof schema>;

export const STANDARD_GLASS: GlassSettings = schema.parse({});

/** Shortcuts for how see-through the glass is. They leave every other setting alone. */
export const GLASS_STYLES = [
  { value: "standard", label: "Standard", transparency: 50, blur: 0 },
  { value: "clear", label: "Clear", transparency: 90, blur: 0 },
  { value: "frosted", label: "Frosted", transparency: 35, blur: 12 },
] as const;

/** The shortcut these settings amount to, or "" when they match none. */
export function glassStyleOf(settings: GlassSettings): string {
  return GLASS_STYLES.find((style) => style.transparency === settings.transparency && style.blur === settings.blur)?.value ?? "";
}

export function parseGlassSettings(text: string | null | undefined): GlassSettings {
  if (!text) return STANDARD_GLASS;
  try {
    const saved: unknown = JSON.parse(text.startsWith("%") ? decodeURIComponent(text) : text);
    return schema.parse(saved);
  } catch {
    return STANDARD_GLASS;
  }
}

type Rgb = [number, number, number];

/** The parts of one piece of glass, as the kit's engine is about to draw it, that the settings change. */
export interface GlassFrame {
  hx: number;
  hy: number;
  shadow: number;
  cursorLight: boolean;
  pointerLight?: boolean;
  tune?: { rim?: number; fresnel?: number; reflection?: number; caustic?: number; saturation?: number };
  /** Absent on tinted glass, which is painted rather than seen through. */
  refraction?: {
    refract: number;
    magnify: number;
    dispersion: number;
    frost: number;
    blur?: number;
    radial?: number;
    bezel?: { depth: number; bend: number; zoom?: number; split?: number; shine?: number };
  };
  /** The panel of an open menu. */
  blob?: { material?: { frost: number; blur: number; saturation?: number; color?: Rgb } };
}

export function tuneGlass<Frame extends GlassFrame>(frame: Frame, settings: GlassSettings): Frame {
  const { transparency, blur } = settings;
  const bend = settings.bend / 100;
  const fringe = settings.fringe / 100;
  const saturation = settings.saturation / 100;
  // The kit's radial bend is a share of the window, made for a large card: on a button it needs scaling down.
  const radial = 0.065 * bend * Math.min(1, Math.min(frame.hx, frame.hy) / 100);
  const shine = settings.shine / 100;
  // From 50 towards 100 a piece's own tint thins to nothing; towards 0 it fills in.
  const cover = (own: number) => (transparency >= 50 ? own * ((100 - transparency) / 50) : own + (1 - own) * ((50 - transparency) / 50));

  const next: GlassFrame = {
    ...frame,
    shadow: frame.shadow * (settings.shadow / 100),
    cursorLight: frame.cursorLight && settings.pointerLight,
    pointerLight: settings.pointerLight ? frame.pointerLight : false,
    tune: {
      ...frame.tune,
      rim: (frame.tune?.rim ?? 1) * shine,
      fresnel: (frame.tune?.fresnel ?? 1) * shine,
      reflection: (frame.tune?.reflection ?? 1) * shine,
      caustic: (frame.tune?.caustic ?? 1) * shine,
      saturation: (frame.tune?.saturation ?? 1) * saturation,
    },
  };

  if (frame.refraction) {
    const own = frame.refraction;
    const refraction = {
      ...own,
      frost: cover(own.frost),
      blur: (own.blur ?? 0) + blur,
      refract: own.refract * bend,
      dispersion: own.dispersion + fringe,
      magnify: own.magnify + settings.magnify / 250,
      radial: own.radial === undefined ? undefined : own.radial * bend,
      bezel: own.bezel && { ...own.bezel, bend: own.bezel.bend * bend },
    };
    if (settings.bendStyle === "radial") {
      refraction.radial = radial;
      refraction.bezel = undefined;
    }
    if (settings.bendStyle === "bezel") {
      // A bevel as the kit draws one, 36px at most, with its line of light so it reads as a bevel.
      const depth = Math.min(0.8 * Math.min(frame.hx, frame.hy), 36);
      refraction.bezel = { depth, bend: 1.5 * depth * bend, split: 0.12 + 0.2 * fringe, shine: Math.min(1, 0.6 * shine) };
      refraction.radial = undefined;
    }
    next.refraction = refraction;
  }

  const panel = frame.blob?.material;
  if (panel) {
    next.blob = {
      ...frame.blob,
      material: { ...panel, frost: cover(panel.frost), blur: panel.blur + blur, saturation: (panel.saturation ?? 1) * saturation },
    };
  }

  return next as Frame;
}
