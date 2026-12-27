package expo.modules.grabberxglass

import android.graphics.Color
import android.graphics.Path
import android.graphics.RectF
import kotlin.math.abs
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
  /** Hybrid glass, with a tone, frost and light of its own (GlassFace.kt), in place of Liquid. Never a lens. */
  var hybrid = false
  /** Hybrid: the quieter, milkier Frosted glass of the PC, which is built the same way. */
  var frosted = false
  /** Hybrid: how far it has gone over from a control's glass (0) into that of the menu that grows out of it (1). */
  var grown = 1f
  /** How far a menu has come out of its control, 0 to 1. Its shadow comes with it. */
  var emerged = 1f
  /** Hybrid: it stands off the page, as a tab bar does, and casts a deeper shadow. */
  var floating = false
  /** Hybrid: how blurred what shows through is, and how far in from the rim the bend reaches. */
  var frost = 100f
  var edge = 100f
  var transparency = 50f
  var blur = 0f
  var bend = 100f
  var bendStyle = "rim"
  var fringe = 0f
  var magnify = 0f
  var saturation = 100f
  var shine = 100f
  var shadowStrength = 100f
  /** A resting white pill that turns to a clear lens while held (the PC's Switch knob and slider thumb). */
  var lens = false
  /**
   * dp of the resting pill of a lens that grows as it opens: the view is laid out at the lens's size and the glass goes
   * from this size to the view's (pressedLens in controls/glass/physics.ts). 0: the glass is the view at any press.
   * For a menu of Hybrid glass, `restHeight` is the height of the control it grows out of.
   */
  var restWidth = 0f
  var restHeight = 0f
  /** What shows where nothing is drawn behind the glass, over the theme's own grey. */
  var ground: Int? = null
  /** dp at the trailing end that the body leaves free for a droplet (GlassInput's clear button). */
  var bodyInset = 0f
  /** A lens over a track that is glass itself: clear from the start, as the pill under it is painted on the track. */
  var overGlass = false

  /** How much of the light of a tilted phone lies on its face, from 0 to 1; its rim has all of it. */
  var sheen = 0f

  /** How much of a menu Hybrid glass is. */
  val panel: Float
    get() = if (variant == "panel") grown.coerceIn(0f, 1f) else 0f
}

/**
 * A neighbour of the same group, in px from the middle of this glass, unscaled by this glass's transform, with the flash
 * and light of a press on it, which run on into this side of the bridge between them (`join`, COHESION).
 */
internal data class Neighbor(
  val x: Float,
  val y: Float,
  val halfX: Float,
  val halfY: Float,
  val radius: Float,
  val glowX: Float,
  val glowY: Float,
  val glowReach: Float,
  val glow: Float,
  val join: Float,
)

/** Glass placed inside a wider view, as a tab or segment lens is: px from the view's middle. Without a `unit` it is shaded as glass that fills the view. */
internal data class GlassShape(val centerX: Float, val centerY: Float, val halfX: Float, val halfY: Float, val radius: Float, val unit: Float)

/**
 * The control a menu swells out of (GOOEY in engine.ts), in px from the middle of the menu's view. The two hold on to each other by a
 * neck half `neck` wide and `soft` deep, which on a small control (`fade`) belongs to the side that faces the menu. Only what lies outside the control is drawn.
 */
internal data class Host(val x: Float, val y: Float, val halfX: Float, val halfY: Float, val neck: Float, val soft: Float, val fade: Float)

/** Room round a menu that swells, dp: for its neck, whatever shape it has by then. A room that changed would have the blur behind it made again in every frame. */
private const val NECK_ROOM = 20f

/** What moves on one piece of glass, frame by frame. Positions are in px from the middle of the glass. */
internal data class GlassMotion(
  /** The white light of a press (LIGHT), 0 to 1 with a little overshoot. */
  val light: Float,
  val touchX: Float,
  val touchY: Float,
  /** The PRESS spring: a button swelling, or a lens morphing from the resting pill (0) to clear glass (1). May overshoot. */
  val press: Float,
  /** The flash of a press (GLOW): where, how far it reaches (px) and how strong. */
  val glowX: Float,
  val glowY: Float,
  val glowReach: Float,
  val glow: Float,
  /** How much the rim leans towards the touch (CURSOR_LIGHT), and the way to it. */
  val leanMix: Float,
  val leanX: Float,
  val leanY: Float,
  /** How much of that lean is the phone's, tilted (TiltLight.kt), and not a finger's. */
  val tilt: Float,
  /** The droplet: its centre from the middle of the glass, radius and neck softness, px. */
  val dropX: Float,
  val dropR: Float,
  val dropK: Float,
  /** How much of `bodyInset` the body has given up to the droplet, 0 to 1. */
  val bodyPull: Float,
  val neighbors: List<Neighbor>,
  /** The smooth-union softness of a bridge to a neighbour, px (COHESION). */
  val melt: Float,
  /** px the glass has swollen by on each side: the gel wobble of a press (HOVER_GROW). */
  val growX: Float,
  val growY: Float,
  /** Where a lens track has put the lens. Null: the glass fills the view. */
  val shape: GlassShape?,
  /** The control this menu swells out of. */
  val host: Host?,
)

/** The PC's slider optics (controls/glass/physics.ts sliderOptics), in the same 120-unit lens. */
private const val LENS_REFRACT = 37f
private const val LENS_REST_REFRACT = 6f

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
  /** Frost, colour and hairline only: nothing bends and no light plays on it, whatever the settings say. */
  val flat: Boolean = false,
)

// GlassButton (glass-layer.tsx): sharp, 60% tint.
private val REGULAR = Variant(0.6f, 0f, 1f, 0.12f, 1.6f, 1f, 1f, 0f, 0f)
// Over photos and video: the same lens under a thinner tint.
private val CLEAR = Variant(0.3f, 0f, 1f, 0.12f, 1.6f, 1f, 1f, 0f, 0f)
// Floating fields (CARD in glass-popup.tsx): frosted, vivid, the bend tight to the edge.
private val FROSTED = Variant(0.6f, 10.25f, 1.5f, 0f, 12f, 0.7f, 0.5f, 0.08f, 0.45f)
// Menus, sheets, dialogs and notices: the same frost and colour as a plain blurred panel.
private val PANEL = Variant(0.82f, 10.25f, 1.5f, 0f, 12f, 0.7f, 0f, 0.08f, 0.45f, flat = true)

/** A finger or pointer turns the light of Liquid glass by less than half, which a phone that leans has to show without either. */
private const val TILT_LEAN = 2f
internal const val TILT_SHEEN_LIGHT = 0.1f
internal const val TILT_SHEEN_DARK = 0.1f
/** A knob at rest is solid white, on which only the shade can be seen. */
private const val TILT_KNOB = 2.5f

/** LIGHT_SHADE in packages/shared/src/lib/glass-settings.ts: the kit's shading turns white glass on a white page grey, so a thin line draws its edge. */
private const val LIGHT_REFLECTION = 0f
private const val LIGHT_INNER = 0.2f
private const val LIGHT_LINE = 0.1f
private const val LIGHT_LINE_DP = 0.75f

private val NO_HOST = listOf(0f, 0f, 0f, 0f, 0f, 0f, 0f)

/** Never quite nothing: glass without a shadow has less room round it, and would be laid out again when it gets one. */
internal fun emerging(material: GlassMaterial): Float = max(0.01f, material.emerged.coerceIn(0f, 1f))

/** The lens is designed 120 units tall; every optic is in those units (engine.ts). */
internal const val DESIGN_HEIGHT = 120f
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
  /** Room around the view for the glass's shadow and swell, px. */
  val padX: Int,
  val padTop: Int,
  val padBottom: Int,
  /** The body's middle from the view's middle (a droplet's room, or where a track put the lens). */
  val bodyX: Float,
  val bodyY: Float,
  val glowX: Float,
  val glowY: Float,
  val glowReach: Float,
  val glow: Float,
  val leanX: Float,
  val leanY: Float,
  val leanMix: Float,
  /** The light of a tilted phone: how strongly it lies on the glass, and how much of a menu's frame turns to it. */
  val sheen: Float,
  val tilt: Float,
  val dropX: Float,
  val dropR: Float,
  val dropK: Float,
  /** Up to two neighbours, five numbers each (x, y, half width, half height, radius), in units. */
  val near: List<Float>,
  /** Each neighbour's flash (x, y, reach, amount), then how joined each is, for the light that runs over the bridge. */
  val nearGlow: List<Float>,
  val nearCount: Int,
  val melt: Float,
  /** How much of what is behind shows through the frost as it is. */
  val sharp: Float,
  /** Hybrid glass. Null for Liquid. */
  val face: GlassFace?,
  /** The control it swells out of, and the neck between them, in units: seven numbers, all 0 for other glass. */
  val host: List<Float>,
  /** px of the page past the layer that a small picture below it holds, for the light on the rim (LensLayers.kt). 0: no such picture. */
  val around: Int,
  /** Deviation of the blur of that picture, px. */
  val aroundSigma: Float,
) {
  /** Its own colour covers all that is behind it, so there is nothing to look at: a lens at rest, above all. */
  val opaque: Boolean
    get() = face == null && cover >= 1f

  /** A panel's frost, colour and hairline, with every optic of the shader at zero. */
  val plain: Boolean
    get() = face == null && mode == BEND_RIM && refract == 0f && magnify == 0f && dispersion == 0f && topReflection == 0f && topBase == 0f &&
      inner == 0f && rim == 0f && fresnel == 0f && caustic == 0f && bezelShine == 0f

  /** The glass's box in a `width`×`height` view, px. */
  fun box(width: Int, height: Int, into: RectF) {
    val x = width / 2f + bodyX * unit
    val y = height / 2f + bodyY * unit
    into.set(x - halfX * unit, y - halfY * unit, x + halfX * unit, y + halfY * unit)
  }

  /** The glass's shape in a `width`×`height` view, px: `box` gets its bounds, `into` its outline. */
  fun outline(width: Int, height: Int, box: RectF, into: Path) {
    box(width, height, box)
    into.rewind()
    into.addRoundRect(box, radius * unit, radius * unit, Path.Direction.CW)
  }
}

/**
 * Works one piece of glass out, as glass-layer.tsx and glass-lens.tsx do and as `tuneGlass` (packages/shared/src/lib/glass-settings.ts)
 * then changes it. Positions of the motion are px from the middle of the view.
 */
internal fun lensOf(
  material: GlassMaterial,
  width: Int,
  height: Int,
  density: Float,
  screenWidth: Int,
  screenHeight: Int,
  motion: GlassMotion,
): GlassLens {
  val press = motion.press.coerceIn(-0.12f, 1.15f)
  val pressed = press.coerceIn(0f, 1f)
  val variant = when (material.variant) {
    "clear" -> CLEAR
    "frosted" -> FROSTED
    "panel" -> PANEL
    else -> REGULAR
  }
  val lensing = material.lens
  val hybrid = material.hybrid && !lensing
  val panel = if (hybrid) material.panel else 0f
  val shape = motion.shape
  val host = motion.host
  val morphing = lensing && shape == null && material.restWidth > 0f && material.restHeight > 0f
  val cornerPx = material.cornerRadius * density

  val halfXPx: Float
  val halfYPx: Float
  val radiusPx: Float
  val unit: Float
  val restHeightPx: Float
  val pill: Boolean
  var insetPx = 0f
  val fillingUnit = max(1f, if (hybrid) controlHeight(material, height / density) * density else min(min(width, height).toFloat(), REST_HEIGHT_DP * density)) / DESIGN_HEIGHT
  if (shape != null) {
    halfXPx = shape.halfX
    halfYPx = shape.halfY
    unit = if (shape.unit > 0f) shape.unit else fillingUnit
    pill = shape.radius < 0f
    radiusPx = if (pill) min(halfXPx, halfYPx) else min(shape.radius, min(halfXPx, halfYPx))
    // The option under the lens, which the lens is designed 1.35 times as tall as.
    restHeightPx = unit * DESIGN_HEIGHT / 1.35f
  } else if (morphing) {
    val restX = material.restWidth * density / 2f
    val restY = material.restHeight * density / 2f
    halfXPx = lerp(restX, width / 2f, press)
    halfYPx = lerp(restY, height / 2f, press)
    unit = max(1f, height.toFloat()) / DESIGN_HEIGHT
    pill = true
    radiusPx = min(halfXPx, halfYPx)
    restHeightPx = restY * 2f
  } else {
    insetPx = (material.bodyInset * density * motion.bodyPull.coerceIn(0f, 1.06f)).coerceIn(0f, max(0f, width - height.toFloat()))
    halfXPx = (width - insetPx) / 2f + motion.growX
    halfYPx = height / 2f + motion.growY
    val shortSide = min(width, height).toFloat()
    unit = fillingUnit
    pill = cornerPx >= shortSide / 2f - 0.5f
    radiusPx = if (pill) min(halfXPx, halfYPx) else min(cornerPx, min(halfXPx, halfYPx))
    restHeightPx = height.toFloat()
  }
  val halfShort = max(1f, min(halfXPx, halfYPx))
  val radius = max(0f, min(radiusPx, halfShort - 0.5f)) / unit

  val bend = material.bend / 100f
  val fringe = material.fringe / 100f
  val shine = material.shine / 100f

  // A lens (pressedLens in physics.ts): frosted white at rest, clear while held. The spring may overshoot a little.
  val clearness = if (lensing) pressed else 1f
  val frost = if (material.overGlass) 0f else 1f - clearness
  val restBevel = if (lensing) restHeightPx / unit * 0.42f else DESIGN_HEIGHT * 0.42f
  val pressedBevel = lerp(restBevel, 62f, pressed)
  val bevel = max(2f, if (pill) pressedBevel else min(pressedBevel, radius * 1.2f))

  val flat = variant.flat && !hybrid
  val mode = if (flat) BEND_RIM else when (material.bendStyle) {
    "bezel" -> BEND_BEZEL
    "radial" -> BEND_RADIAL
    else -> BEND_RIM
  }
  val halfShortDp = halfShort / density
  val bezelDepth = when {
    mode != BEND_BEZEL -> 0f
    // The PC draws a knob or lens in its own design units, so its limit of 36 is in those, not dp. A deeper bevel
    // bends light past the middle of so small a lens and folds what is under it back on itself.
    lensing -> min(0.8f * halfShort / unit, 36f)
    else -> min(0.8f * halfShortDp, 36f) * density / unit
  }
  val band = when {
    mode == BEND_BEZEL -> bezelDepth
    pill -> 0f
    else -> pressedBevel * 0.35f * variant.bendDepth
  }
  val fieldRadius = min(max(radius, band), max(0f, (halfShort - 0.5f) / unit))
  // The PC's radial bend is a share of the window, made for a large card: on a button it is scaled down.
  val radial = if (mode == BEND_RADIAL) 0.065f * bend * min(1f, halfShortDp / 100f) else 0f

  val cover = covering(variant.cover, material.transparency)

  // One colour across the glass, as engine.ts lays it: a greyer rim reads as a second layer. Over media the PC's viewer
  // colour.
  val center = if (material.dark && material.variant == "clear") 0xff1c1c1e.toInt() else if (material.dark) 0xff2a2c31.toInt() else 0xffffffff.toInt()
  val tint = material.tintColor
  val strength = material.tintStrength.coerceIn(0f, 1f)

  val surface = material.ground ?: if (material.dark) 0xff17181c.toInt() else 0xffdedfe2.toInt()
  val face = if (hybrid) faceOf(material, width / density, height / density, halfShort / density, unit / density, surface) else null
  // On a dark page the light on Hybrid glass is that of Liquid, weaker on a field. On a light one it has its own.
  val kitLight = if (!hybrid) variant.light else if (!material.dark || material.frosted) 0f else (if (material.variant == "frosted") 0.25f else 1f) * (1f - panel)
  val light = kitLight * shine
  val shadow = if (material.shadow) material.shadowStrength / 100f * emerging(material) else 0f
  val cast = shadow > 0f

  val longSide = 2f * max(halfXPx, halfYPx)
  val lightSpan = (0.9f * longSide).coerceIn(36f * density, 180f * density)
  val glassColor = if (tint == null) center else mix(center, tint, strength)
  // Liquid glass of a light colour. A knob or lens keeps its shading: it lies on a coloured track.
  val pale = !hybrid && !lensing && !flat && !material.dark && 0.2126f * Color.red(glassColor) + 0.7152f * Color.green(glassColor) + 0.0722f * Color.blue(glassColor) > 127.5f
  val lineAlpha = if (material.dark) variant.lineDark else if (pale) LIGHT_LINE else variant.lineLight

  val centerX = (shape?.centerX ?: (-insetPx / 2f)) / unit
  val centerY = (shape?.centerY ?: 0f) / unit
  val near = ArrayList<Float>(10)
  val nearGlow = ArrayList<Float>(10)
  val joins = floatArrayOf(0f, 0f)
  motion.neighbors.take(2).forEachIndexed { i, n ->
    near.add(n.x / unit)
    near.add(n.y / unit)
    near.add(n.halfX / unit)
    near.add(n.halfY / unit)
    near.add(n.radius / unit)
    nearGlow.add(n.glowX / unit)
    nearGlow.add(n.glowY / unit)
    nearGlow.add(n.glowReach / unit)
    nearGlow.add(n.glow)
    joins[i] = n.join
  }
  while (near.size < 10) near.add(0f)
  while (nearGlow.size < 8) nearGlow.add(0f)
  nearGlow.add(joins[0])
  nearGlow.add(joins[1])
  val lensShade = if (lensing) clearness else 1f

  // Room around the view for everything outside it: the shadow, the swell of a press and a lens wider than its view.
  val castX = if (cast) ceil(51f * unit).toInt() else 0
  // Hybrid glass looks a little past its edge, where its rim shows both sides of it, and casts another shadow.
  val seeing = if (face == null || material.ground != null) 0f else max(18f * density, 0.25f * (if (host == null) halfShort else min(width, height) / 2f) + 2f * density)
  val castRoom = if (face == null) 0f else castRoom(face) * unit
  val castDrop = if (face == null) 0f else face.castY * unit
  val necking = if (host == null) 0 else ceil(NECK_ROOM * density + max(0f, abs(host.y) - host.halfY - height / 2f)).toInt()
  val roomX = max(necking, if (face == null) castX else ceil(max(castRoom, seeing)).toInt())
  val roomTop = max(necking, if (face == null) (if (cast) ceil(24f * unit).toInt() else 0) else ceil(max(castRoom - castDrop, seeing)).toInt())
  val roomBottom = max(necking, if (face == null) (if (cast) ceil(86f * unit).toInt() else 0) else ceil(max(castRoom + castDrop, seeing)).toInt())
  val overX = if (host != null) 0f else max(0f, max(centerX * unit + halfXPx - width / 2f, -centerX * unit + halfXPx - width / 2f))
  val overY = if (host != null) 0f else max(0f, max(centerY * unit + halfYPx - height / 2f, -centerY * unit + halfYPx - height / 2f))

  return GlassLens(
    unit = unit,
    halfX = halfXPx / unit,
    halfY = halfYPx / unit,
    radius = radius,
    fieldRadius = fieldRadius,
    band = band,
    bevel = bevel,
    mode = mode,
    refract = if (flat) {
      0f
    } else if (hybrid) {
      44f * bend
    } else if (lensing) {
      lerp(LENS_REST_REFRACT, LENS_REFRACT, pressed) * lerp(0.06f, 1f, clearness) * bend
    } else {
      lerp(44f, 37f, pressed) * bend
    },
    magnify = if (flat) 0f else material.magnify / 250f + if (shape != null) 0.12f * pressed else 0f,
    dispersion = if (flat) 0f else (variant.dispersion + fringe) * lensShade,
    bendCurve = if (hybrid) PANEL.bendCurve else variant.bendCurve,
    edgeBand = 0.35f * if (hybrid) PANEL.bendDepth else variant.bendDepth,
    bezelDepth = bezelDepth,
    bezelPull = 1.5f * bezelDepth * bend,
    bezelSplit = 0.12f + 0.2f * fringe,
    bezelShine = if (mode == BEND_BEZEL) min(1f, 0.6f * shine) * lensShade else 0f,
    radialX = radial * screenWidth / unit,
    radialY = radial * screenHeight / unit,
    cssPx = density / unit,
    saturation = if (hybrid) panelSaturation(material) else variant.saturation * material.saturation / 100f,
    color = if (hybrid) panelColor(material) else glassColor,
    // A panel of Liquid glass holds words: the transparency setting only ever fills it in.
    cover = if (hybrid) panelCover(material) else if (lensing) frost else cover.coerceIn(if (variant.flat) variant.cover else 0f, 1f),
    // A fully frosted pill is flat: no reflection, inner shading or caustic, and only a trace of rim.
    topReflection = 0.3f * light * lensShade * (if (pale) LIGHT_REFLECTION else 1f),
    topBase = 0.02f * light * lensShade * (if (pale) LIGHT_REFLECTION else 1f),
    inner = if (hybrid) 0.1f * kitLight else if (flat) 0f else 0.1f * lensShade * (if (pale) LIGHT_INNER else 1f),
    // A field's rim is brighter than the rest of its light (OPTICS in glass-input.tsx).
    rim = 0.55f * light * (if (hybrid && material.variant == "frosted") 3f else if (!lensing) 1f else if (material.overGlass) clearness else lerp(0.04f, 1f, clearness)),
    fresnel = if (flat) 0f else 0.02f * shine * (1f - panel),
    caustic = 0.08f * light * lensShade,
    shadow = 0.12f * lerp(0.55f, 1f, pressed) * shadow * lensShade,
    shadowSoft = 34f * lerp(0.6f, 1f, pressed),
    shadowOffset = 22f * lerp(0.5f, 1f, pressed),
    lightX = motion.touchX / unit,
    lightY = motion.touchY / unit,
    lightRadius = lightSpan / unit,
    light = motion.light.coerceIn(0f, 1f) * if (material.dark) 0.16f else 0.3f,
    lineColor = if (material.dark) Color.WHITE else Color.BLACK,
    lineAlpha = if (hybrid) 0f else lineAlpha,
    lineWidth = (if (pale) LIGHT_LINE_DP else 0.6f) * density / unit,
    // One flat colour behind it looks the same blurred, so a pane on solid ground is spared the extra layer.
    // The PC's softness of a held lens (blurCenter, 0.35) is a mip level, which is 0 at the size of these lenses, not a length.
    blurSigma = if (material.ground != null && !lensing) {
      0f
    } else if (hybrid) {
      frostOf(material) * density
    } else {
      (variant.blurDp + material.blur + if (lensing) 4f * frost * material.frost / 100f else 0f) * density
    },
    fallbackSigma = if (hybrid || material.overGlass) 0f else (if (material.variant == "clear") 3f else 12f) * density,
    surface = surface,
    padX = ceil(overX).toInt() + roomX + 2,
    padTop = ceil(overY).toInt() + roomTop + 2,
    padBottom = ceil(overY).toInt() + roomBottom + 2,
    bodyX = centerX,
    bodyY = centerY,
    glowX = motion.glowX / unit,
    glowY = motion.glowY / unit,
    glowReach = motion.glowReach / unit,
    glow = motion.glow,
    leanX = motion.leanX,
    leanY = motion.leanY,
    leanMix = motion.leanMix + motion.tilt * (TILT_LEAN - 1f),
    sheen = if (lensing) 0f else motion.tilt * shine * (if (material.dark) TILT_SHEEN_DARK else TILT_SHEEN_LIGHT) *
      // A menu begins as the control it grows out of, which has all of the light.
      if (hybrid && material.variant == "panel") lerp(1f, material.sheen, panel) else material.sheen,
    tilt = motion.tilt,
    dropX = motion.dropX / unit,
    dropR = motion.dropR / unit,
    dropK = motion.dropK / unit,
    near = near,
    nearGlow = nearGlow,
    nearCount = min(2, motion.neighbors.size),
    melt = motion.melt / unit,
    sharp = 0f,
    face = face,
    host = if (host == null) NO_HOST else listOf(host.x / unit, host.y / unit, host.halfX / unit, host.halfY / unit, host.neck / unit, host.soft / unit, host.fade),
    around = 0,
    aroundSigma = 0f,
  )
}

internal fun mix(a: Int, b: Int, t: Float): Int = Color.rgb(
  lerp(Color.red(a).toFloat(), Color.red(b).toFloat(), t).toInt(),
  lerp(Color.green(a).toFloat(), Color.green(b).toFloat(), t).toInt(),
  lerp(Color.blue(a).toFloat(), Color.blue(b).toFloat(), t).toInt(),
)
