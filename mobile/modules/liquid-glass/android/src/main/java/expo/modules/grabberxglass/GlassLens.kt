package expo.modules.grabberxglass

import android.graphics.Color
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

/** What JavaScript says one piece of glass is made of. Percentages are those of Settings → Glass, as on the PC. */
internal class GlassMaterial {
  var cornerRadius = 0f
  var variant = "regular"
  var dark = false
  var tintColor: Int? = null
  var tintStrength = 1f
  var shadow = true
  var transparency = 50f
  var blur = 0f
  var bend = 100f
  var bendStyle = "rim"
  var fringe = 0f
  var magnify = 0f
  var saturation = 100f
  var shine = 100f
  var shadowStrength = 100f
}

/** The PC kit's own numbers for one kind of glass, before the settings change them. */
private class Variant(
  /** How much of the glass colour covers what shows through. */
  val cover: Float,
  val blurDp: Float,
  val saturation: Float,
  val dispersion: Float,
  val bendCurve: Float,
  val bendDepth: Float,
  /** × rim light, reflection and caustic. */
  val light: Float,
  /** A hairline inside the rim. */
  val lineLight: Float,
  val lineDark: Float,
)

// GlassButton (glass-layer.tsx): sharp, 60% tint.
private val REGULAR = Variant(0.6f, 0f, 1f, 0.12f, 1.6f, 1f, 1f, 0f, 0f)
// Over photos and video: the same lens under a thinner tint.
private val CLEAR = Variant(0.3f, 0f, 1f, 0.12f, 1.6f, 1f, 1f, 0f, 0f)
// Menus and dialogs (CARD in glass-popup.tsx): frosted, vivid, the bend tight to the edge.
private val FROSTED = Variant(0.6f, 10.25f, 1.5f, 0f, 12f, 0.7f, 0.5f, 0.08f, 0.45f)

/** The lens is designed 120 units tall; every optic is in those units (engine.ts). */
private const val DESIGN_HEIGHT = 120f
/** Large glass is shaded as if it were this tall, or its bevel would take over the whole sheet. */
private const val REST_HEIGHT_DP = 72f

internal const val BEND_RIM = 0
internal const val BEND_BEZEL = 1
internal const val BEND_RADIAL = 2

/**
 * One piece of glass worked out for its size: what the shader takes. Lengths are in design units unless named. Two
 * lenses with the same numbers are equal, so a change of props that changes nothing costs no new effect.
 */
internal data class GlassLens(
  val unit: Float,
  val halfX: Float,
  val halfY: Float,
  val radius: Float,
  val fieldRadius: Float,
  val band: Float,
  val bevel: Float,
  val mode: Int,
  val refract: Float,
  val magnify: Float,
  val dispersion: Float,
  val bendCurve: Float,
  val edgeBand: Float,
  val bezelDepth: Float,
  val bezelPull: Float,
  val bezelSplit: Float,
  val bezelShine: Float,
  val radialX: Float,
  val radialY: Float,
  val cssPx: Float,
  val saturation: Float,
  val color: Int,
  val colorEdge: Int,
  val cover: Float,
  val topReflection: Float,
  val topBase: Float,
  val inner: Float,
  val rim: Float,
  val fresnel: Float,
  val caustic: Float,
  val shadow: Float,
  val shadowSoft: Float,
  val shadowOffset: Float,
  val lightX: Float,
  val lightY: Float,
  val lightRadius: Float,
  val light: Float,
  val lineColor: Int,
  val lineAlpha: Float,
  val lineWidth: Float,
  /** Deviation of the frost, px. */
  val blurSigma: Float,
  /** Android 12 can't bend, so it frosts at least this much to read as glass. */
  val fallbackSigma: Float,
  /** What shows where nothing is drawn behind the glass. */
  val surface: Int,
  /** Room around the glass for its shadow, px. */
  val padX: Int,
  val padTop: Int,
  val padBottom: Int,
)

/**
 * Works one piece of glass out, as glass-layer.tsx does and as `tuneGlass` (src/lib/glass-settings.ts) then changes
 * it. `press` runs from 0 to 1. The touch is in px from the middle of the glass.
 */
internal fun lensOf(
  material: GlassMaterial,
  width: Int,
  height: Int,
  density: Float,
  screenWidth: Int,
  screenHeight: Int,
  press: Float,
  touchX: Float,
  touchY: Float,
): GlassLens {
  val variant = when (material.variant) {
    "clear" -> CLEAR
    "frosted" -> FROSTED
    else -> REGULAR
  }
  val shortSide = min(width, height).toFloat()
  val unit = max(1f, min(shortSide, REST_HEIGHT_DP * density)) / DESIGN_HEIGHT
  val halfShort = shortSide / 2f
  val cornerPx = material.cornerRadius * density
  val pill = cornerPx >= halfShort - 0.5f
  val radius = max(0f, min(cornerPx, halfShort - 0.5f)) / unit

  val bend = material.bend / 100f
  val fringe = material.fringe / 100f
  val shine = material.shine / 100f

  val pressedBevel = lerp(DESIGN_HEIGHT * 0.42f, 62f, press)
  val bevel = max(2f, if (pill) pressedBevel else min(pressedBevel, radius * 1.2f))

  val mode = when (material.bendStyle) {
    "bezel" -> BEND_BEZEL
    "radial" -> BEND_RADIAL
    else -> BEND_RIM
  }
  val halfShortDp = halfShort / density
  val bezelDepth = if (mode == BEND_BEZEL) min(0.8f * halfShortDp, 36f) * density / unit else 0f
  val band = when {
    mode == BEND_BEZEL -> bezelDepth
    pill -> 0f
    else -> pressedBevel * 0.35f * variant.bendDepth
  }
  val fieldRadius = min(max(radius, band), max(0f, (halfShort - 0.5f) / unit))
  // The PC's radial bend is a share of the window, made for a large card: on a button it is scaled down.
  val radial = if (mode == BEND_RADIAL) 0.065f * bend * min(1f, halfShortDp / 100f) else 0f

  val transparency = material.transparency
  val cover = if (transparency >= 50f) {
    variant.cover * ((100f - transparency) / 50f)
  } else {
    variant.cover + (1f - variant.cover) * ((50f - transparency) / 50f)
  }

  // glassTokens (controls/glass/tokens.ts); over media the PC's viewer colour.
  val media = material.dark && material.variant == "clear"
  val center = if (media) 0xff1c1c1e.toInt() else if (material.dark) 0xff2a2c31.toInt() else 0xfff9fafc.toInt()
  val edge = if (media) 0xff1c1c1e.toInt() else if (material.dark) 0xff1c1d21.toInt() else 0xffe2e4e9.toInt()
  val tint = material.tintColor
  val strength = material.tintStrength.coerceIn(0f, 1f)

  val light = variant.light * shine
  val shadow = if (material.shadow) material.shadowStrength / 100f else 0f
  val cast = shadow > 0f

  val longSide = max(width, height).toFloat()
  val lightSpan = (0.9f * longSide).coerceIn(36f * density, 180f * density)
  val lineAlpha = if (material.dark) variant.lineDark else variant.lineLight

  return GlassLens(
    unit = unit,
    halfX = width / 2f / unit,
    halfY = height / 2f / unit,
    radius = radius,
    fieldRadius = fieldRadius,
    band = band,
    bevel = bevel,
    mode = mode,
    refract = lerp(44f, 37f, press) * bend,
    magnify = material.magnify / 250f,
    dispersion = variant.dispersion + fringe,
    bendCurve = variant.bendCurve,
    edgeBand = 0.35f * variant.bendDepth,
    bezelDepth = bezelDepth,
    bezelPull = 1.5f * bezelDepth * bend,
    bezelSplit = 0.12f + 0.2f * fringe,
    bezelShine = if (mode == BEND_BEZEL) min(1f, 0.6f * shine) else 0f,
    radialX = radial * screenWidth / unit,
    radialY = radial * screenHeight / unit,
    cssPx = density / unit,
    saturation = variant.saturation * material.saturation / 100f,
    color = if (tint == null) center else mix(center, tint, strength),
    colorEdge = if (tint == null) edge else mix(edge, tint, strength),
    cover = cover.coerceIn(0f, 1f),
    topReflection = 0.3f * light,
    topBase = 0.02f * light,
    inner = 0.1f,
    rim = 0.55f * light,
    fresnel = 0.02f * shine,
    caustic = 0.08f * light,
    shadow = 0.12f * lerp(0.55f, 1f, press) * shadow,
    shadowSoft = 34f * lerp(0.6f, 1f, press),
    shadowOffset = 22f * lerp(0.5f, 1f, press),
    lightX = touchX / unit,
    lightY = touchY / unit,
    lightRadius = lightSpan / unit,
    light = press * if (material.dark) 0.16f else 0.3f,
    lineColor = if (material.dark) Color.WHITE else Color.BLACK,
    lineAlpha = lineAlpha,
    lineWidth = 0.6f * density / unit,
    blurSigma = (variant.blurDp + material.blur) * density,
    fallbackSigma = (if (material.variant == "clear") 3f else 12f) * density,
    surface = if (material.dark) 0xff17181c.toInt() else 0xffdedfe2.toInt(),
    padX = if (cast) ceil(51f * unit).toInt() + 2 else 2,
    padTop = if (cast) ceil(24f * unit).toInt() + 2 else 2,
    padBottom = if (cast) ceil(86f * unit).toInt() + 2 else 2,
  )
}

private fun lerp(a: Float, b: Float, t: Float) = a + (b - a) * t

private fun mix(a: Int, b: Int, t: Float): Int = Color.rgb(
  lerp(Color.red(a).toFloat(), Color.red(b).toFloat(), t).toInt(),
  lerp(Color.green(a).toFloat(), Color.green(b).toFloat(), t).toInt(),
  lerp(Color.blue(a).toFloat(), Color.blue(b).toFloat(), t).toInt(),
)
