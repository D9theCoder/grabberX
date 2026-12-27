/**
 * The settings of Liquid Glass on the phone (docs/DESIGN.md §8.2): the PC's own (`packages/shared/src/lib/glass-settings.ts`) plus
 * the two about the phone's tab bar and the light that follows its tilt.
 */
import { z } from "zod";
import { GLASS_STYLES, hasFace, parseGlassSettings as parsePcSettings, STANDARD_GLASS as PC_STANDARD } from "@grabberx/shared/lib/glass-settings";
import type { GlassSettings as PcGlassSettings } from "@grabberx/shared/lib/glass-settings";

export { GLASS_BENDS, GLASS_STYLES, GLASS_SURFACES, GLASS_TEMPOS, glassStyleOf, hasFace } from "@grabberx/shared/lib/glass-settings";

const phoneSchema = z.object({
  /** The colour of the selected tab, or the app's own. */
  tabColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .nullable()
    .catch(null),
  shrinkTabs: z.boolean().catch(true),
  /** The light on the glass moves as the phone is tilted, as the PC's does with the pointer. */
  tiltLight: z.boolean().catch(true),
});

/** `limitFrames` and `followSystem` come with the PC's settings and have nothing to do on a phone; `merge` melts nearby buttons together. */
export type GlassSettings = PcGlassSettings & z.infer<typeof phoneSchema>;

export const STANDARD_GLASS: GlassSettings = { ...PC_STANDARD, ...phoneSchema.parse({}) };

export function parseGlassSettings(text: string | null): GlassSettings {
  let saved: Record<string, unknown> = {};
  try {
    const read: unknown = JSON.parse(text ?? "null");
    if (read && typeof read === "object") saved = read as Record<string, unknown>;
  } catch {
    return STANDARD_GLASS;
  }
  // Until 1.0 the phone saved a style by name, where the PC saves what the style stands for.
  const style = saved.transparency === undefined ? GLASS_STYLES.find((entry) => entry.value === (saved.style === "frosted" ? "soft" : saved.style)) : undefined;
  const pc = parsePcSettings(JSON.stringify(style ? { ...saved, transparency: style.transparency, blur: style.blur } : saved));
  return { ...pc, ...phoneSchema.parse(saved) };
}

/**
 * What a piece of glass is for: a control, a control over a photo or video, a frosted field that floats, or a panel
 * that holds content (a menu, sheet, dialog or notice), which only blurs and never bends.
 */
export type GlassKind = "control" | "media" | "surface" | "panel";

const VARIANTS = { control: "regular", media: "clear", surface: "frosted", panel: "panel" } as const;

/**
 * How much of the light of a tilted phone lies on the face of a piece, from 0 to 1. Its rim has all of it. Bars that float, round
 * buttons, knobs and what plays media have the whole; words that are read keep it very faint.
 */
export const SHEEN = { full: 1, faint: 0.35, none: 0 } as const;
export type Sheen = keyof typeof SHEEN;

/** What each kind has. A field stays clean under what is typed. */
export const sheenOf = (kind: GlassKind): Sheen => (kind === "surface" ? "none" : kind === "panel" ? "faint" : "full");

/**
 * What one piece of glass is told. Hybrid and Frosted glass have a frost and an edge where Liquid has a blur and a bend shape, so each is
 * told the other's as if it had never been touched.
 */
export function glassMaterial(settings: GlassSettings, kind: GlassKind) {
  const faced = hasFace(settings.surface);
  return {
    variant: VARIANTS[kind],
    hybrid: faced,
    frosted: settings.surface === "frosted",
    // Glass over media keeps its own dark colour, as in the PC's viewer: what is on it is white.
    tint: kind === "media" ? null : settings.tint,
    transparency: settings.transparency,
    blur: faced ? 0 : settings.blur,
    frost: faced ? settings.frost : 100,
    edge: faced ? settings.edge : 100,
    bend: settings.bend,
    bendStyle: faced ? ("rim" as const) : settings.bendStyle,
    fringe: settings.fringe,
    magnify: settings.magnify,
    saturation: settings.saturation,
    shine: settings.shine,
    shadowStrength: settings.shadow,
  };
}
