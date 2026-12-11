/**
 * What the app can tell its glass library (docs/DESIGN.md §8.2). How much the glass blurs and bends is the library's
 * own and can't be set.
 */
import { z } from "zod";

export const GLASS_STYLES = [
  { value: "standard", label: "Standard" },
  { value: "clear", label: "Clear" },
  { value: "frosted", label: "Frosted" },
] as const;

const color = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i)
  .nullable()
  .catch(null);

const schema = z.object({
  /** Standard is frosted controls, and clear glass over photos and video. */
  style: z.enum(["standard", "clear", "frosted"]).catch("standard"),
  /** A colour laid over the glass, or none. */
  tint: color,
  /** How strongly the tint is laid, in percent. */
  strength: z.number().min(10).max(70).catch(30),
  /** Buttons swell and light up under the finger. */
  touch: z.boolean().catch(false),
  /** The colour of the selected tab, or the app's own. */
  tabColor: color,
  shrinkTabs: z.boolean().catch(true),
});

export type GlassSettings = z.infer<typeof schema>;

export const STANDARD_GLASS: GlassSettings = schema.parse({});

export function parseGlassSettings(text: string | null): GlassSettings {
  if (!text) return STANDARD_GLASS;
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    return STANDARD_GLASS;
  }
}

/** What one piece of glass is told. Glass over a photo or video is always dark, as what's on it is white. */
export function glassMaterial(settings: GlassSettings, overMedia: boolean) {
  const clear = settings.style === "clear" || (settings.style === "standard" && overMedia);
  const alpha = Math.round((settings.strength / 100) * 255)
    .toString(16)
    .padStart(2, "0");
  return {
    variant: clear ? ("clear" as const) : ("regular" as const),
    colorScheme: overMedia ? ("dark" as const) : ("auto" as const),
    tint: settings.tint ? `${settings.tint}${alpha}` : undefined,
  };
}
