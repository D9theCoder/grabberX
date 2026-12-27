package expo.modules.grabberxglass

import android.content.Context
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Path
import android.graphics.RectF
import android.os.Build
import android.view.View
import android.view.ViewTreeObserver
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import java.util.Collections
import java.util.WeakHashMap
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

internal const val TAU = (2 * PI).toFloat()

/** LIGHT in engine.ts: up in 0.24 s with a little overshoot, down in 0.42 s. */
private val LIGHT_RISE = TAU / 0.24f
private const val LIGHT_RISE_ZETA = 0.8f
private val LIGHT_FADE = TAU / 0.42f

/** SPRINGS.press in engine.ts: a button swelling, a knob or lens turning from a pill into clear glass. */
internal const val PRESS_OMEGA = 16f
internal const val PRESS_ZETA = 0.6f

/** GLOW, GLOW_SMALL and GLOW_BRIEF in engine.ts. */
private object Glow {
  const val AMOUNT = 3.55f
  const val STACK = 3f
  const val SELECT = 0.45f
  const val SELECT_REACH = 1.6f
  const val SELECT_SPREAD = 1.2f
  const val HOLD = 0.2f
  const val FADE = 5.5f
  const val SPREAD_SPEED = 5f
  const val REACH = 1.65f
  const val REACH_SMALL = 0.7f
  const val SPREAD = 3f
  const val SPREAD_SMALL = 0.7f
  const val RISE = 60f
  const val RISE_SMALL = 24f
  const val BRIEF_HOLD = 0.05f
  const val BRIEF_RISE = 90f
  const val BRIEF_FADE = 11f
  const val BRIEF_SPREAD_SPEED = 10f
}

/** SPRINGS.dropletOut and dropletIn in engine.ts. */
private const val DROP_OUT_OMEGA = 5f
private const val DROP_OUT_ZETA = 0.72f
private const val DROP_IN_OMEGA = 13f
private const val DROP_IN_ZETA = 0.7f

/** How much of its own colour glass with nothing behind it to look through shows, at the least. */
private const val PAGE_COVER = 0.92f

/** COHESION in engine.ts: the bridge's softness (dp), and how much of a press light runs over a bridge. */
private const val MELT_DP = 6f
private const val BRIDGE_LIGHT = 0.07f

/** The glass of buttons that melt into each other (COHESION), by group. UI thread only. */
internal object GlassGroups {
  private val groups = HashMap<String, MutableSet<GlassSurfaceView>>()

  fun join(name: String, surface: GlassSurfaceView) {
    groups.getOrPut(name) { Collections.newSetFromMap(WeakHashMap()) }.add(surface)
  }

  fun leave(name: String, surface: GlassSurfaceView) {
    val members = groups[name] ?: return
    members.remove(surface)
    if (members.isEmpty()) groups.remove(name)
  }

  fun members(name: String): Set<GlassSurfaceView> = groups[name] ?: emptySet()
}

/** What a tab or segment lens looks at besides the backdrop found behind it, and what lies on it. */
internal interface LensContent {
  /** Goes up whenever either picture may have changed. */
  val revision: Long

  /** Paints what the lens looks at over the backdrop, in the lens view's coordinates. */
  fun paintBehind(canvas: Canvas)

  /** Paints what lies on the frosted pill, unbent, in the lens view's coordinates. */
  fun paintFront(canvas: Canvas)
}

/**
 * The matrix that takes `from`'s own coordinates into `to`'s, through both views' and their parents' transforms, so
 * glass sees what is behind it where it is on screen whatever scales or moves either of them.
 */
internal class ViewMap {
  private val source = Matrix()
  private val target = Matrix()
  private val inverse = Matrix()

  @RequiresApi(Build.VERSION_CODES.Q)
  fun between(from: View, to: View, into: Matrix) {
    source.reset()
    from.transformMatrixToGlobal(source)
    target.reset()
    to.transformMatrixToGlobal(target)
    if (target.invert(inverse)) into.setConcat(inverse, source) else into.reset()
  }
}

/**
 * One piece of glass. It has no children: it lies behind what React draws on it. It redraws when what is behind it
 * changes, when it moves over its backdrop, when a neighbour it melts into moves, and while one of its own springs
 * moves, and at no other time.
 */
class GlassSurfaceView(context: Context, appContext: AppContext) : PlacedView(context, appContext), BackdropWatcher, TiltLit {
  override val view: View get() = this
  internal val material = GlassMaterial()
  var interactive = false
  var held = false
  /** Where the finger is, in dp from the top left of the window. */
  var touchX = 0f
  var touchY = 0f
  /** Flashes (GLOW) where it is pressed, as the PC's buttons do. */
  var glows = false
  /** The rim leans towards the finger while it is down (CURSOR_LIGHT). */
  var leans = false
  /** The rim's light, and a soft one over the glass, come from the side the phone is leaned to (TiltLight). */
  var tilts = false
    set(value) {
      if (field == value) return
      field = value
      followTilt()
      redraw()
    }
  private var windowSeen = false
  /** The light changed while this glass couldn't be seen. */
  private var unlit = false
  /** Each change lights a choice made on this surface, sized by the control it grew out of, `choiceHeight` dp tall. */
  var choice = 0
  var choiceHeight = 0f
  private var chosenAt = 0
  private var flashChoice = false
  /** A droplet pinched off the trailing end (1) or melted back in (0), and its diameter, dp. */
  var drop = 0f
  var dropSize = 0f
  /** Reduced motion: every spring is where it is going at once. */
  var still = false
  var group: String? = null
    set(value) {
      if (field == value) return
      field?.let { GlassGroups.leave(it, this) }
      field = value
      if (value != null && isAttachedToWindow) GlassGroups.join(value, this)
    }
  var merge = true

  /** Held by a GlassPressView or a lens track, which move the glass themselves rather than through props. */
  private var driven = false

  internal var content: LensContent? = null
    set(value) {
      if (field === value) return
      field = value
      revision++
      lens = null
      invalidate()
    }
  private var shape: GlassShape? = null
  /** A menu on its way out of its control, dp from the middle of this view, which stays where the menu will rest. */
  internal class Swelling {
    var x = 0f
    var y = 0f
    var width = 0f
    var height = 0f
    var hostX = 0f
    var hostY = 0f
    var hostWidth = 0f
    var hostHeight = 0f
    var neckWidth = 0f
    var neckSoft = 0f
    var neckFade = 0f
  }
  internal val swelling = Swelling()
  /** A lens whose pill is painted on the track beneath it: at rest there is nothing of it to draw. */
  internal var resting = false
    set(value) {
      if (field == value) return
      field = value
      invalidate()
    }
  private var growX = 0f
  private var growY = 0f

  private var backdrop: GlassBackdropView? = null
  private var searchedAt = -1
  /** The backdrop changed while this glass couldn't be seen. */
  private var stale = false
  private val viewMap = ViewMap()
  private val toBackdrop = Matrix()
  private val reach = PageReach()
  private val values = FloatArray(9)
  private val seen = FloatArray(9)
  private var revision = 0L
  private val here = IntArray(2)
  private val there = IntArray(2)
  private val flashSeen = FloatArray(4)
  private val box = RectF()
  private val outline = Path()

  private var lens: GlassLens? = null
  private var layers: LensLayers? = null
  private val painter = CanvasGlass()
  /** It was last drawn by `layers`, and not over what already lies behind it. */
  private var layered = false

  /** Goes up each time it draws, for glass that draws this glass again (a tab lens over its capsule). */
  internal var drawn = 0L
    private set

  private val light = Spring()
  private val press = Spring()
  private val glow = Spring()
  private val spread = Spring()
  private val dropping = Spring()
  /** How far the droplet is on its way in, 0 to 1: the bridge is held flat then. */
  private var closing = 0f
  private var leanMix = 0f
  private var lit = false
  private var lightX = 0f
  private var lightY = 0f
  private var aimX = 0f
  private var aimY = -1f
  private var flashLevel = 0f
  private var flashHold = 0f
  private var flashBrief = false
  private var flashX = 0f
  private var flashY = 0f
  private var neighbors: List<Neighbor> = emptyList()
  /** A lens track runs the press spring itself, so the shape and the optics move in one frame. */
  private var pressGiven = false

  private val clock = FrameClock(this) { dt ->
    val moving = step(dt)
    redraw()
    moving
  }

  // Reanimated and scrolling move views without redrawing them, so each frame asks where the glass is now.
  private val follow = ViewTreeObserver.OnPreDrawListener {
    if (unlit && width > 0 && isShown && alpha != 0f && !outOfSight()) {
      unlit = false
      invalidate()
    }
    // On a page there is nothing to follow: it looks at no backdrop, and melts into nothing.
    if (onPage && backdrop == null && group == null) return@OnPreDrawListener true
    // Glass nobody can see has no use for the walks below; setting its alpha back invalidates it, and that finds it again.
    if (width == 0 || height == 0 || alpha == 0f || !isShown || outOfSight()) {
      if (neighbors.isNotEmpty()) {
        neighbors = emptyList()
        redraw()
      }
      return@OnPreDrawListener true
    }
    followBackdrop()
    followNeighbors()
    true
  }

  init {
    setWillNotDraw(false)
  }

  /** The glass itself has changed: it is worked out anew when next drawn. */
  private fun redraw() {
    lens = null
    invalidate()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(follow)
    group?.let { GlassGroups.join(it, this) }
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(follow)
    TiltLight.unwatch(this)
    group?.let { GlassGroups.leave(it, this) }
    watch(null)
    searchedAt = -1
    clock.stop()
    light.snap(0f)
    press.snap(0f)
    glow.snap(0f)
    spread.snap(0f)
    flashHold = 0f
    leanMix = 0f
    lit = false
    driven = false
    growX = 0f
    growY = 0f
    neighbors = emptyList()
    lens = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) layers?.release()
    layers = null
    super.onDetachedFromWindow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    redraw()
  }

  /** Called once after React has set the props of one update. */
  fun commit() {
    if (held) {
      val (x, y) = local(touchX, touchY)
      if (!lit) pressedAt(x, y) else aim(x, y)
    }
    lit = held || driven
    if (choice != chosenAt) {
      chosenAt = choice
      val (x, y) = local(touchX, touchY)
      startFlash(x, y, false, Glow.SELECT)
      flashChoice = true
    }
    clock.wake()
    redraw()
  }

  private fun pressedAt(x: Float, y: Float) {
    lightX = x
    lightY = y
    aim(x, y)
    if (glows) startFlash(x, y, false)
  }

  private fun aim(x: Float, y: Float) {
    if (hypot(x, y) <= 0.5f) return
    val angle = atan2(y, x)
    aimX = cos(angle)
    aimY = sin(angle)
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    windowSeen = visibility == VISIBLE
    followTilt()
  }

  private fun followTilt() {
    if (tilts && !material.lens && windowSeen && isAttachedToWindow && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) TiltLight.watch(this) else TiltLight.unwatch(this)
  }

  override fun tiltChanged() {
    lens = null
    if (!isShown || alpha == 0f || outOfSight()) unlit = true else invalidate()
  }

  /** Held down at (x, y), px from the middle of this glass: lights there, and flashes once if it glows. */
  internal fun drive(x: Float, y: Float) {
    if (!held && !driven) pressedAt(x, y)
    driven = true
    lit = true
    clock.wake()
  }

  /** The finger holding it has moved to (x, y): the rim light leans there. */
  internal fun driveTo(x: Float, y: Float) {
    if (!driven) return
    aim(x, y)
    redraw()
  }

  internal fun letGo() {
    if (!driven) return
    driven = false
    lit = held
    clock.wake()
  }

  /** The swell of a press on each side, px (the gel wobble). */
  internal fun swell(x: Float, y: Float) {
    if (x == growX && y == growY) return
    growX = x
    growY = y
    redraw()
  }

  internal fun place(next: GlassShape?) {
    if (next == shape) return
    shape = next
    redraw()
  }

  internal fun followPress(value: Float) {
    pressGiven = true
    if (press.snap(value)) redraw()
  }

  /** A lens has landed on a track `track` dp tall: lit once and briefly by the light of a choice, as on the PC. */
  internal fun landed(track: Float) {
    startFlash(0f, 0f, true, Glow.SELECT)
    flashChoice = true
    choiceHeight = track
    clock.wake()
  }

  internal val glowing: Boolean
    get() = glow.x > 0.004f || flashHold > 0f

  /** A point in the window, dp, as px from the middle of this glass. */
  private fun local(x: Float, y: Float): Pair<Float, Float> {
    getLocationInWindow(here)
    val density = resources.displayMetrics.density
    val (sx, sy) = scaleOf(this)
    return Pair(
      (x * density - here[0]) / sx - width / 2f,
      (y * density - here[1]) / sy - height / 2f,
    )
  }

  /** 1 for glass no wider than twice its height, 0 past 2.4 times (GLOW_SMALL). */
  private fun smallness() = 1f - smoothstep(2f, 2.4f, width / max(height, 1).toFloat())

  private fun startFlash(x: Float, y: Float, brief: Boolean, share: Float = 1f) {
    flashChoice = false
    // A light that is still bright keeps spreading from where it is: only a fresh one starts small.
    if (glow.x < 0.08f) spread.snap(0f)
    flashX = x.coerceIn(-width / 2f, width / 2f)
    flashY = y.coerceIn(-height / 2f, height / 2f)
    flashBrief = brief
    flashLevel = min(max(glow.x, 0f) + share, Glow.STACK)
    flashHold = if (brief) Glow.BRIEF_HOLD else Glow.HOLD
  }

  /** Advances every spring; true while any still moves. */
  private fun step(dt: Float): Boolean {
    val down = held || driven
    val lightOn = interactive && down
    val leanOn = leans && down
    val dropOn = drop
    if (still) {
      light.snap(if (lightOn) 1f else 0f)
      if (!pressGiven) press.snap(if (down) 1f else 0f)
      dropping.snap(dropOn)
      closing = if (dropOn > 0f) 0f else 1f
      glow.snap(0f)
      spread.snap(0f)
      flashHold = 0f
      leanMix = if (leanOn) 1f else 0f
      return false
    }
    var moving = if (lightOn) {
      light.step(1f, LIGHT_RISE, LIGHT_RISE_ZETA, dt)
    } else {
      light.step(0f, LIGHT_FADE, 1f, dt)
    }
    if (!pressGiven) moving = press.step(if (down) 1f else 0f, PRESS_OMEGA, PRESS_ZETA, dt) || moving
    moving = (if (dropOn > 0f) dropping.step(dropOn, DROP_OUT_OMEGA, DROP_OUT_ZETA, dt) else dropping.step(0f, DROP_IN_OMEGA, DROP_IN_ZETA, dt)) || moving
    closing = (closing + (if (dropOn > 0f) -12f else 12f) * dt).coerceIn(0f, 1f)

    val leanTarget = if (leanOn) 1f else 0f
    leanMix += (leanTarget - leanMix) * min(1f, dt * 6f)
    if (abs(leanMix - leanTarget) < 0.002f) leanMix = leanTarget else moving = true

    // The light of a choice takes the wide values, whatever the shape of the surface it is on.
    val small = if (flashChoice) 0f else smallness()
    val flashLit = (glows && down && !flashBrief) || flashHold > 0f
    val holding = flashHold > 0f
    flashHold = max(0f, flashHold - dt)
    val rise = if (flashBrief) Glow.BRIEF_RISE else lerp(Glow.RISE, Glow.RISE_SMALL, small)
    val fade = if (flashBrief) Glow.BRIEF_FADE else Glow.FADE
    val spreadSpeed = if (flashBrief) Glow.BRIEF_SPREAD_SPEED else Glow.SPREAD_SPEED
    val a = glow.step(if (flashLit) flashLevel else 0f, if (flashLit) rise else fade, 1f, dt)
    val b = spread.step(if (flashLit || glow.x > 0.004f) 1f else 0f, spreadSpeed, 1f, dt)
    return holding || a || (b && glow.x > 0.004f) || moving
  }

  private fun flashReach(): Float {
    val far = spread.x.coerceIn(0f, 1f)
    if (flashChoice) return choiceHeight * resources.displayMetrics.density * (Glow.SELECT_REACH + Glow.SELECT_SPREAD * far)
    val small = smallness()
    return height * (lerp(Glow.REACH, Glow.REACH_SMALL, small) + lerp(Glow.SPREAD, Glow.SPREAD_SMALL, small) * far)
  }

  /** The flash on this glass: where, how far and how strong; all 0 when it is dark. */
  private fun flashState(into: FloatArray) {
    val on = glow.x > 0.004f
    // The light of a lens that has landed lies in the middle of the lens, not in that of the track it travels over.
    val landed = if (flashBrief) shape else null
    into[0] = if (on) flashX + (landed?.centerX ?: 0f) else 0f
    into[1] = if (on) flashY + (landed?.centerY ?: 0f) else 0f
    into[2] = if (on) flashReach() else 0f
    into[3] = if (on) max(0f, glow.x) * Glow.AMOUNT else 0f
  }

  private fun swollen(density: Float) = with(swelling) {
    GlassShape(x * density, y * density, width * density / 2f, height * density / 2f, material.cornerRadius * density, 0f)
  }

  private fun hostOf(density: Float) = with(swelling) {
    Host(hostX * density, hostY * density, hostWidth * density / 2f, hostHeight * density / 2f, neckWidth * density, neckSoft * density, neckFade)
  }

  private fun motion(): GlassMotion {
    val density = resources.displayMetrics.density
    val size = dropSize * density
    // The droplet rests at the trailing end; the body pulls back from it, and past it as the spring overshoots.
    val t = if (size > 0f) dropping.x.coerceIn(0f, 1.06f) else 0f
    val showDrop = t > 0.001f
    val pull = material.bodyInset * density * t
    // The gooey bridge opens as the droplet leaves and closes once it has snapped. On its way in it only
    // fills the dip between the two, or it would swell the body's end.
    val bridge = size * 0.34f * smoothstep(0f, 0.15f, t) * (1f - smoothstep(0.8f, 1f, t))
    val dip = hypot(size / 2f, pull / 2f) - size / 2f
    val neck = lerp(bridge, min(bridge, 4f * dip), closing)
    flashState(flashSeen)
    // A finger's light goes before that of the tilt, and gives way to it as it fades.
    val rest = if (tilts) 1f - leanMix else 0f
    val towardX = aimX * leanMix + TiltLight.x * rest
    val towardY = aimY * leanMix + TiltLight.y * rest
    val lean = if (rest > 0f) hypot(towardX, towardY) else leanMix
    return GlassMotion(
      light = light.x,
      touchX = lightX,
      touchY = lightY,
      press = press.x,
      glowX = flashSeen[0],
      glowY = flashSeen[1],
      glowReach = flashSeen[2],
      glow = flashSeen[3],
      leanMix = min(1f, lean),
      leanX = if (rest > 0f && lean > 1e-4f) towardX / lean else aimX,
      leanY = if (rest > 0f && lean > 1e-4f) towardY / lean else aimY,
      tilt = hypot(TiltLight.x, TiltLight.y).coerceAtMost(1f) * rest,
      dropX = if (showDrop) width / 2f - size / 2f else 0f,
      dropR = if (showDrop) size / 2f else 0f,
      dropK = if (showDrop) neck else 0f,
      bodyPull = if (size > 0f) t else 1f,
      neighbors = neighbors,
      melt = MELT_DP * density,
      growX = growX,
      growY = growY,
      shape = if (swelling.width > 0f) swollen(density) else shape,
      host = if (swelling.width > 0f && swelling.hostWidth > 0f) hostOf(density) else null,
    )
  }

  /**
   * A button on a page. The page's own backdrop holds it, so it can't look through that, and it must not find another
   * one, such as the screen under a page that slides in. What lies behind it is one colour, its `ground`.
   */
  private val onPage: Boolean
    get() = material.ground != null && !material.lens

  private fun watch(next: GlassBackdropView?) {
    if (next === backdrop) return
    backdrop?.unwatch(this)
    backdrop = next
    next?.watch(this)
  }

  override fun backdropChanged() {
    if (!isShown || alpha == 0f || outOfSight()) stale = true else invalidate()
  }

  /** Well clear of the window, as most of a long page is, or a screen that has yet to slide in. */
  private fun outOfSight(): Boolean {
    getLocationInWindow(here)
    val window = rootView
    val reach = 2 * max(width, height)
    return here[0] > window.width || here[1] > window.height || here[0] < -reach || here[1] < -reach
  }

  private fun followBackdrop() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    if (onPage) {
      watch(null)
      return
    }
    if (stale) {
      stale = false
      invalidate()
    }
    // Searching walks the view tree, too much for every frame of a scroll while the last answer still holds.
    GlassRegistry.follow(drawingTime)
    val window = rootView
    val middleInWindow = here[0] + width / 2 in 0 until window.width && here[1] + height / 2 in 0 until window.height
    var found = backdrop
    // Lock in a null result (such as glass inside a screen's own backdrop) once the middle is in the window, so
    // scrolling toolbar buttons don't walk the entire view tree every frame.
    if (searchedAt != GlassRegistry.version || (found == null && !middleInWindow) || (found != null && (!found.isShown || !found.active))) {
      found = GlassRegistry.behind(this)
      searchedAt = if (found != null || middleInWindow) GlassRegistry.version else -1
    }
    if (found != null) viewMap.between(found, this, toBackdrop) else toBackdrop.reset()
    toBackdrop.getValues(values)
    if (found === backdrop && values.indices.all { abs(values[it] - seen[it]) < 0.01f }) return
    watch(found)
    values.copyInto(seen)
    revision++
    invalidate()
  }

  /** The glass of its group that is near enough to melt into it, in its own unscaled px. */
  private fun followNeighbors() {
    val members = group?.takeIf { merge }?.let(GlassGroups::members)
    val next = if (members == null || members.size < 2 || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      emptyList()
    } else {
      val density = resources.displayMetrics.density
      val melt = MELT_DP * density
      val (sx, sy) = scaleOf(this)
      val centerX = here[0] + width * sx / 2f
      val centerY = here[1] + height * sy / 2f
      var found: ArrayList<Neighbor>? = null
      for (other in members) {
        if (other === this || other.width == 0 || other.height == 0 || !other.isShown || !other.merge) continue
        other.getLocationInWindow(there)
        val (ox, oy) = scaleOf(other)
        val halfX = (other.width / 2f + other.growX) * ox / sx
        val halfY = (other.height / 2f + other.growY) * oy / sy
        val x = (there[0] + other.width * ox / 2f - centerX) / sx
        val y = (there[1] + other.height * oy / 2f - centerY) / sy
        val gap = max(abs(x) - halfX - width / 2f - growX, abs(y) - halfY - height / 2f - growY)
        if (gap > melt) continue
        val radius = min(other.material.cornerRadius * density * ox / sx, min(halfX, halfY) - 0.5f).coerceAtLeast(0f)
        other.flashState(flashSeen)
        (found ?: ArrayList<Neighbor>(2).also { found = it }).add(
          Neighbor(
            x, y, halfX, halfY, radius,
            glowX = x + flashSeen[0] * ox / sx,
            glowY = y + flashSeen[1] * oy / sy,
            glowReach = flashSeen[2] * ox / sx,
            glow = flashSeen[3],
            join = (1f - smoothstep(melt / 4f, melt / 2f, gap)) * BRIDGE_LIGHT,
          ),
        )
      }
      found?.also { it.sortBy { n -> abs(n.x) + abs(n.y) } } ?: emptyList()
    }
    if (next == neighbors) return
    neighbors = next
    redraw()
  }

  override fun onDraw(canvas: Canvas) {
    if (width == 0 || height == 0 || alpha == 0f || !isShown || resting) return
    drawn++
    val current = lens ?: resolve().also { lens = it }
    val extra = content
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && canvas.isHardwareAccelerated) {
      val shaded = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU
      // A tab's lens at rest is a pill of one colour. What scrolls behind it can't be seen, so it isn't drawn for it.
      val covered = shaded && current.opaque
      val behind = if (covered) null else backdrop
      val around = if (shaded) current.around else 0
      val picture = behind?.picture(
        reach.of(
          toBackdrop,
          -(current.padX + around).toFloat(),
          -(current.padTop + around).toFloat(),
          (width + current.padX + around).toFloat(),
          (height + current.padBottom + around).toFloat(),
        ),
      )
      // The layers start from the ground's colour, so on a page the shader draws the same glass as over a backdrop: a menu
      // that shrinks back into its button hands over to glass that looks like its own.
      val grounded = onPage && shaded
      if (picture != null || extra != null || grounded || (covered && backdrop?.ready == true)) {
        val into = layers ?: LensLayers().also { layers = it }
        into.draw(canvas, current, width, height, picture, behind?.backdropVersion ?: 0L, if (covered) 0L else revision + (extra?.revision ?: 0L), steady = extra == null) { recording ->
          if (covered) return@draw
          if (picture != null) {
            recording.save()
            recording.concat(toBackdrop)
            recording.drawRenderNode(picture)
            recording.restore()
          }
          extra?.paintBehind(recording)
        }
        if (extra != null) drawFront(canvas, current, extra)
        layered = true
        return
      }
    }
    layered = false
    drawAlone(canvas, current)
    if (extra != null) drawFront(canvas, current, extra)
  }

  private fun drawAlone(canvas: Canvas, lens: GlassLens) {
    painter.shadow(canvas, lens, width, height)
    // On a page it is painted over the page itself, so it covers it no more than the settings say.
    painter.material(canvas, lens, width, height, if (onPage) lens.cover else max(lens.cover, PAGE_COVER), alone = true)
  }

  /** What lies on a frosted lens (the chosen label in the chosen colour), cut to its shape and fading as it clears. */
  private fun drawFront(canvas: Canvas, lens: GlassLens, content: LensContent) {
    val frost = 1f - press.x.coerceIn(0f, 1f)
    if (frost <= 0.01f) return
    lens.outline(width, height, box, outline)
    val saved = canvas.save()
    canvas.clipPath(outline)
    if (frost < 0.99f) canvas.saveLayerAlpha(box, (frost * 255).roundToInt())
    content.paintFront(canvas)
    canvas.restoreToCount(saved)
  }

  /** Draws this glass again into `canvas`, at its own place, for glass in front of it that looks through it. */
  internal fun replay(canvas: Canvas) {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && layered) layers?.replay(canvas) else lens?.let { drawAlone(canvas, it) }
  }

  private fun resolve(): GlassLens {
    val metrics = resources.displayMetrics
    return lensOf(material, width, height, metrics.density, metrics.widthPixels, metrics.heightPixels, motion())
  }
}

/** How much a view is scaled on screen by its own and its parents' transforms. */
internal fun scaleOf(view: View): Pair<Float, Float> {
  var x = 1f
  var y = 1f
  for (current in view.upward()) {
    x *= current.scaleX
    y *= current.scaleY
  }
  return Pair(if (x == 0f) 1f else x, if (y == 0f) 1f else y)
}
