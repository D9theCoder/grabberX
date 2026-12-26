/**
 * The settings of Liquid Glass on the phone (docs/DESIGN.md §8.2): the PC's own (`packages/shared/src/lib/glass-settings.ts`) plus
 * the two about the phone's tab bar.
 */
import { z } from "zod";
import { GLASS_STYLES, parseGlassSettings as parsePcSettings, STANDARD_GLASS as PC_STANDARD } from "@grabberx/shared/lib/glass-settings";
import type { GlassSettings as PcGlassSettings } from "@grabberx/shared/lib/glass-settings";

export { GLASS_BENDS, GLASS_STYLES, glassStyleOf } from "@grabberx/shared/lib/glass-settings";

const phoneSchema = z.object({
  /** The colour of the selected tab, or the app's own. */
  tabColor: z
    .string()
    .regex(/^#[0-9a-f]{6}$/i)
    .nullable()
    .catch(null),
  shrinkTabs: z.boolean().catch(true),
});

/** `highRefresh` and `followSystem` come with the PC's settings and have nothing to do on a phone; `merge` melts nearby buttons together. */
export type GlassSettings = PcGlassSettings & z.infer<typeof phoneSchema>;

/** The phone draws its own glass, which is told what the PC's `liquid` is. */
const PHONE_SURFACE = { surface: "liquid" } as const;

export const STANDARD_GLASS: GlassSettings = { ...PC_STANDARD, ...PHONE_SURFACE, ...phoneSchema.parse({}) };

export function parseGlassSettings(text: string | null): GlassSettings {
  let saved: Record<string, unknown> = {};
  try {
    const read: unknown = JSON.parse(text ?? "null");
    if (read && typeof read === "object") saved = read as Record<string, unknown>;
  } catch {
    return STANDARD_GLASS;
  }
  // Until 1.0 the phone saved a style by name, where the PC saves what the style stands for.
  const style = saved.transparency === undefined ? GLASS_STYLES.find((entry) => entry.value === saved.style) : undefined;
  const pc = parsePcSettings(JSON.stringify(style ? { ...saved, transparency: style.transparency, blur: style.blur } : saved));
  return { ...pc, frost: PC_STANDARD.frost, ...PHONE_SURFACE, ...phoneSchema.parse(saved) };
}

/**
 * What a piece of glass is for: a control, a control over a photo or video, a frosted field that floats, or a panel
 * that holds content (a menu, sheet, dialog or notice), which only blurs and never bends.
 */
export type GlassKind = "control" | "media" | "surface" | "panel";

const VARIANTS = { control: "regular", media: "clear", surface: "frosted", panel: "panel" } as const;

/** What one piece of glass is told. */
export function glassMaterial(settings: GlassSettings, kind: GlassKind) {
  return {
    variant: VARIANTS[kind],
    // Glass over media keeps its own dark colour, as in the PC's viewer: what is on it is white.
    tint: kind === "media" ? null : settings.tint,
    transparency: settings.transparency,
    blur: settings.blur,
    bend: settings.bend,
    bendStyle: settings.bendStyle,
    fringe: settings.fringe,
    magnify: settings.magnify,
    saturation: settings.saturation,
    shine: settings.shine,
    shadowStrength: settings.shadow,
  };
}
