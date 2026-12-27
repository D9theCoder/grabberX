package expo.modules.grabberxglass

import android.graphics.Color
import kotlin.math.max
import kotlin.math.min

/** The PC's Hybrid and Frosted glass on one page (FROSTED and HYBRID in glass-surface.tsx). It shows a light `l` as `lift + l * (gain - curve * l)`. */
private class Tone(
  val gamma: Float,
  val lift: Float,
  val gain: Float,
  val curve: Float,
  val saturation: Float,
  val shine: Float,
  val sheen: Float,
  val hairline: Float,
  val hairlineCap: Float,
  /** What solid glass shows: white, or the grey of the kit's dark panels. */
  val solid: Float,
)

private val LIGHT_TONE = Tone(1.4f, 0.50196f, 0.55f, 0.06f, 1.2f, 0.198f, 0.099f, 0.38f, 0.3f, 1f)
/** Frosted: the same on a light page, milkier on a dark one. */
private val DARK_FROSTED_TONE = Tone(0.8f, 0.11765f, 0.83f, 0.405f, 1.3f, 0.275f, 0.0825f, 0.46f, 0f, 0.2f)
private val DARK_TONE = Tone(0.8f, 0.11765f, 0.62f, 0.34f, 1.3f, 0.275f, 0.0825f, 0.46f, 0f, 0.2f)

/** Deviation of its frost, dp. */
private const val FACE_FROST = 10f
/** How much brighter its light is than that of the frosted glass it comes from. */
private const val FACE_SHINE = 1.5f
/** How much of the light of Liquid glass lies on it on a dark page (`kitLight`): as much as on clear glass so covered. */
private const val KIT_LIGHT = 0.6f
/** Where its edge takes the colour of what is around it from, dp: a button, and a menu. */
private const val SPILL_DP = 60f
private const val FRAME_DP = 26f
/** A shadow has faded to nothing this many deviations out. */
private const val CAST_REACH = 2f
/** The surroundings are kept this much smaller. They are only looked at blurred. */
internal const val AROUND_SCALE = 8

/** CARD and PANEL_DARK in the kit: what opens out of a control is a flat colour over a frost of its own. */
private const val PANEL_FROST = 10f
/** Minimum blur & cover a menu keeps even in Clear style, so its words always stay readable. */
private const val PANEL_FROST_MIN = 6f
/** What of the page shows through that frost as it is (`frostMix`). */
internal const val PANEL_SHARP = 0.11f
private const val PANEL_LIGHT_COVER = 0.6f
private const val PANEL_LIGHT_MIN = 0.45f
private const val PANEL_DARK_COVER = 0.7f
private const val PANEL_DARK_MIN = 0.55f
private const val PANEL_SATURATION = 1.5f
private const val PANEL_CONTROL_DP = 40f

/** TINT_COVER in packages/shared/src/lib/glass-settings.ts: how much of the glass a tint of the user's covers. */
private const val TINT_COVER = 0.35f
private const val TINT_SOLID = 0.5f

/** MIRROR in engine.ts: how far the rim looks as a share of the glass's height (dp, between two limits), and how deep it shows it. */
private const val MIRROR_REACH = 0.55f
private const val MIRROR_NEAREST = 24f
private const val MIRROR_FARTHEST = 96f
private const val MIRROR_DEPTH = 0.58f
private const val MIRROR_BAND = 0.7f

/** What Hybrid glass is besides a GlassLens, as the settings leave it. Lengths are in design units. */
internal data class GlassFace(
  /** 0 is a control's glass, 1 a menu's, and between them one growing out of the other. */
  val panel: Float,
  /** How far the corners ease into the edges. */
  val squircle: Float,
  val lift: Float,
  val gain: Float,
  val curve: Float,
  val saturation: Float,
  /** The frost averages colours to this power. */
  val gamma: Float,
  /** How deep the rim bends, by what share of the shorter half, and how far the colours part there. */
  val bezel: Float,
  val pull: Float,
  val split: Float,
  /** 0 for a glass that is sharp. */
  val frost: Float,
  val shine: Float,
  val sheen: Float,
  val frameShine: Float,
  val frameSheen: Float,
  val hairline: Float,
  val hairlineCap: Float,
  /** Under the light of Liquid glass, as on every dark page. */
  val kitLit: Boolean,
  /** How much of its own light comes from the side of the finger. */
  val follow: Float,
  val tint: Int,
  val tinted: Float,
  val castY: Float,
  val castSoft: Float,
  val cast: Float,
  val nearCastY: Float,
  val nearCastSoft: Float,
  val nearCast: Float,
  val outline: Float,
  val outlineWidth: Float,
  /** Deeper than this from the rim nothing of the rim plays. */
  val play: Float,
  val mirrorLine: Float,
  val mirrorBand: Float,
  val mirrorDepth: Float,
  /** How much of the surroundings' colour the far side of the rim light takes. */
  val mirrorColor: Float,
  val mirrorReach: Float,
  val mirrorSoft: Float,
  /** The glass over one colour, for phones that can't blend it with what is behind (CanvasGlass.kt). */
  val flat: Int,
)

/** A strength of the kit's own as the transparency leaves it: thinned to nothing towards 100, filled in towards 0. */
internal fun covering(own: Float, transparency: Float): Float =
  if (transparency >= 50f) own * ((100f - transparency) / 50f) else own + (1f - own) * ((50f - transparency) / 50f)

/** One number of a tone, on its way to clear glass above the standard transparency and to solid glass below it. */
private fun toned(own: Float, clear: Float, solid: Float, transparency: Float): Float =
  if (transparency >= 50f) lerp(own, clear, (transparency - 50f) / 50f) else lerp(own, solid, (50f - transparency) / 50f)

/** How much of Hybrid glass the user's tint covers. */
private fun dyeing(transparency: Float): Float =
  if (transparency >= 50f) covering(TINT_COVER, transparency) else lerp(TINT_COVER, TINT_SOLID, (50f - transparency) / 50f)

/** Deviation of the frost of Hybrid glass, dp. A menu holds words, so Clear style keeps a readable blur floor. */
internal fun frostOf(material: GlassMaterial): Float {
  val scale = material.frost / 100f
  val face = FACE_FROST * scale
  val panel = if (scale < 1f) lerp(PANEL_FROST_MIN, PANEL_FROST, scale) else PANEL_FROST * scale
  return lerp(face, panel, material.panel)
}

/** The colour and cover of a menu's glass, with the user's tint in it. */
internal fun panelColor(material: GlassMaterial): Int {
  val own = if (material.dark) 0xff333333.toInt() else 0xffffffff.toInt()
  val tint = material.tintColor
  return if (tint == null) own else mix(own, tint, dyeing(material.transparency))
}
/** A menu holds words: higher transparency lightens it, but never drops below a readable cover floor. */
internal fun panelCover(material: GlassMaterial): Float {
  val base = if (material.dark) PANEL_DARK_COVER else PANEL_LIGHT_COVER
  val floor = if (material.dark) PANEL_DARK_MIN else PANEL_LIGHT_MIN
  return if (material.transparency >= 50f) lerp(base, floor, (material.transparency - 50f) / 50f) else lerp(base, 1f, (50f - material.transparency) / 50f)
}
internal fun panelSaturation(material: GlassMaterial): Float = PANEL_SATURATION * material.saturation / 100f

/** The control a menu has grown out of, or this glass itself: what its light, bend and shadow are sized by, dp. */
internal fun controlHeight(material: GlassMaterial, height: Float): Float = when {
  material.panel <= 0f -> height
  material.restHeight > 0f -> material.restHeight
  else -> PANEL_CONTROL_DP
}

/** How far around the glass its rim looks, dp. On a page there is one colour to see. */
internal fun lookOut(material: GlassMaterial, control: Float): Float = when {
  material.ground != null -> 0f
  material.panel >= 1f -> FRAME_DP
  material.dark && !material.frosted -> 1.25f * mirrorReach(control)
  else -> SPILL_DP
}

/** Deviation of the blur in which the rim sees what is around it, dp: half of what the kit spreads a point over. */
internal fun aroundBlur(material: GlassMaterial, control: Float): Float = when {
  material.panel >= 1f -> 6f
  material.dark && !material.frosted -> 0.5f * mirrorReach(control)
  else -> 0.8f * frostOf(material)
}

private fun mirrorReach(control: Float): Float = (control * MIRROR_REACH).coerceIn(MIRROR_NEAREST, MIRROR_FARTHEST)

/** Works the face out for glass `width` by `height` dp (`faceOf` in glass-surface.tsx, `tuneFace` in glass-settings.ts). */
internal fun faceOf(material: GlassMaterial, width: Float, height: Float, halfShort: Float, unitDp: Float, surface: Int): GlassFace {
  // Frosted keeps a light of its own on a dark page too, where Hybrid takes that of Liquid.
  val kitLit = material.dark && !material.frosted
  val tone = if (!material.dark) LIGHT_TONE else if (material.frosted) DARK_FROSTED_TONE else DARK_TONE
  val panel = material.panel
  val control = controlHeight(material, height)
  val shorter = max(1f, if (panel > 0f) control else min(width, height))
  val shine = material.shine / 100f
  val clarity = material.transparency
  val lift = toned(tone.lift, 0f, tone.solid, clarity)
  val gain = toned(tone.gain, 1f, 0f, clarity)
  val curve = toned(tone.curve, 0f, 0f, clarity)
  val frost = if (material.ground != null) 0f else frostOf(material)
  val dyed = if (material.tintColor == null) 0f else dyeing(material.transparency)
  val tint = material.tintColor ?: 0xff000000.toInt()

  // A field's light is a quarter as strong, with a faint dark line on its very edge (OPTICS in glass-input.tsx).
  val field = material.variant == "frosted"
  val clear = ((1f - covering(KIT_LIGHT, material.transparency)) / 0.4f).coerceIn(0f, 1f)
  val mirror = if (kitLit) clear * (1f - panel) * (if (field) 0.25f else 1f) else 0f
  val reach = mirrorReach(control)

  val wide = ((shorter - 64f) / 96f).coerceIn(0f, 1f)
  val strength = if (material.shadow) material.shadowStrength / 100f * emerging(material) else 0f
  val ownY = if (material.floating) 8f else lerp(7f, 8f, wide)
  val ownSoft = if (material.floating) 24f else lerp(2.2f, 12f, wide)
  val own = if (material.floating) (if (material.dark) 0.18f else 0.12f) else lerp(0.012f, 0.06f, wide)

  val l = (0.2126f * Color.red(surface) + 0.7152f * Color.green(surface) + 0.0722f * Color.blue(surface)) / 255f
  val shown = lift + l * (gain - curve * l)
  val grey = (255f * shown.coerceIn(0f, 1f)).toInt()
  val face = mix(Color.rgb(grey, grey, grey), tint, dyed)

  return GlassFace(
    panel = panel,
    squircle = panel,
    lift = lift,
    gain = gain,
    curve = curve,
    saturation = toned(tone.saturation, 1f, 0f, clarity) * material.saturation / 100f,
    gamma = 1f,
    bezel = min(20f, shorter * 0.25f) * material.edge / 100f / unitDp,
    pull = min(1f, 120f / shorter) * material.bend / 100f,
    split = material.fringe / 200f,
    frost = frost,
    shine = tone.shine * (if (material.frosted) 1f else FACE_SHINE) * shine,
    sheen = tone.sheen * shine,
    frameShine = tone.shine * shine,
    frameSheen = tone.sheen * shine,
    hairline = if (kitLit) tone.hairline * panel else tone.hairline,
    hairlineCap = tone.hairlineCap,
    kitLit = kitLit,
    follow = if (material.frosted) 0f else 1f,
    tint = tint,
    tinted = dyed,
    castY = lerp(ownY, if (material.dark) 22f else 20f, panel) / unitDp,
    castSoft = lerp(ownSoft, if (material.dark) 27.5f else 24f, panel) / unitDp,
    cast = lerp(own, if (material.dark) 0.34f else 0.105f, panel) * strength,
    nearCastY = 3f / unitDp,
    nearCastSoft = 5f / unitDp,
    nearCast = if (material.dark) 0f else 0.045f * panel * strength,
    outline = if (field && material.dark) 0.13f else 0f,
    outlineWidth = 0.85f / unitDp,
    play = max(18f, min(halfShort, 20f * material.edge / 100f)) / unitDp,
    mirrorLine = mirror,
    mirrorBand = MIRROR_BAND * mirror,
    mirrorDepth = MIRROR_DEPTH * max(1f, min(halfShort, reach)) / unitDp,
    mirrorColor = clear,
    mirrorReach = reach / unitDp,
    mirrorSoft = reach / unitDp,
    flat = if (panel > 0f) mix(face, panelColor(material), panel) else face,
  )
}

/** Room a shadow takes beside, above and below its glass, in units. */
internal fun castRoom(face: GlassFace): Float = if (face.cast > 0f) CAST_REACH * face.castSoft else 0f
