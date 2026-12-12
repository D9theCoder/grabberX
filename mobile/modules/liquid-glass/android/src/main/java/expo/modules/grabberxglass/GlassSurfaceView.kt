package expo.modules.grabberxglass

import android.content.Context
import android.graphics.Canvas
import android.os.Build
import android.view.Choreographer
import android.view.View
import android.view.ViewTreeObserver
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.util.Collections
import java.util.WeakHashMap
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

/** A damped spring, stepped as the PC's (controls/glass/physics.ts stepSpring). */
internal class Spring(var x: Float = 0f, var v: Float = 0f) {
  /** True while it still moves. */
  fun step(target: Float, omega: Float, zeta: Float, dt: Float): Boolean {
    val d = x - target
    if (zeta > 0.9995f) {
      val b = v + omega * d
      val e = exp(-omega * dt)
      x = target + (d + b * dt) * e
      v = (v - omega * b * dt) * e
    } else {
      val wd = omega * sqrt(1f - zeta * zeta)
      val b = (v + zeta * omega * d) / wd
      val e = exp(-zeta * omega * dt)
      val c = cos(wd * dt)
      val s = sin(wd * dt)
      val moved = (d * c + b * s) * e
      x = target + moved
      v = e * wd * (b * c - d * s) - zeta * omega * moved
    }
    val settled = abs(x - target) < 5e-4f * max(1f, abs(target)) && abs(v) < 0.005f
    if (settled) {
      x = target
      v = 0f
    }
    return !settled
  }

  fun snap(target: Float): Boolean {
    val changed = x != target || v != 0f
    x = target
    v = 0f
    return changed
  }
}

private const val TAU = (2 * PI).toFloat()

/** LIGHT in engine.ts: up in 0.24 s with a little overshoot, down in 0.42 s. */
private val LIGHT_RISE = TAU / 0.24f
private const val LIGHT_RISE_ZETA = 0.8f
private val LIGHT_FADE = TAU / 0.42f

/** PRESS in controls/glass/physics.ts: the knob or thumb turning from a pill into a lens. */
private const val PRESS_OMEGA = 16f
private const val PRESS_ZETA = 0.6f

/** GLOW, GLOW_SMALL and GLOW_BRIEF in engine.ts. */
private object Glow {
  const val AMOUNT = 3.55f
  const val STACK = 3f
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

/** COHESION in engine.ts: the bridge's softness, dp. */
private const val MELT_DP = 6f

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

/**
 * One piece of glass. It has no children: it lies behind what React draws on it. It redraws when what is behind it
 * changes, when it moves over its backdrop, when a neighbour it melts into moves, and while one of its own springs
 * moves, and at no other time.
 */
class GlassSurfaceView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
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
  /** Each new value lights the glass once, briefly, from its middle (GLOW_BRIEF: a tab lens landing). */
  var flash = 0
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

  private var backdrop: GlassBackdropView? = null
  private var searchedAt = -1
  /** The backdrop changed while this glass couldn't be seen. */
  private var stale = false
  private var offsetX = 0
  private var offsetY = 0
  private val here = IntArray(2)
  private val there = IntArray(2)

  private var lens: GlassLens? = null
  private var layers: LensLayers? = null
  private val painter = CanvasGlass()

  private val light = Spring()
  private val clear = Spring()
  private val glow = Spring()
  private val spread = Spring()
  private val dropping = Spring()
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
  private var flashedAt = 0
  private var neighbors: List<Neighbor> = emptyList()

  private var ticking = false
  private var lastFrame = 0L
  private val frame = Choreographer.FrameCallback { now -> tick(now) }

  // Reanimated and scrolling move views without redrawing them, so each frame asks where the glass is now.
  private val follow = ViewTreeObserver.OnPreDrawListener {
    followBackdrop()
    followNeighbors()
    true
  }

  init {
    setWillNotDraw(false)
  }

  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(follow)
    group?.let { GlassGroups.join(it, this) }
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(follow)
    group?.let { GlassGroups.leave(it, this) }
    watch(null)
    Choreographer.getInstance().removeFrameCallback(frame)
    ticking = false
    light.snap(0f)
    clear.snap(0f)
    glow.snap(0f)
    spread.snap(0f)
    flashHold = 0f
    leanMix = 0f
    lit = false
    neighbors = emptyList()
    lens = null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) layers?.release()
    layers = null
    super.onDetachedFromWindow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    lens = null
    invalidate()
  }

  /** Called once after React has set the props of one update. */
  fun commit() {
    val pressing = held
    if (pressing != lit) {
      lit = pressing
      if (pressing) {
        val (x, y) = local(touchX, touchY)
        lightX = x
        lightY = y
        if (glows) startFlash(x, y, false)
      }
    }
    if (pressing) {
      val (x, y) = local(touchX, touchY)
      val d = sqrt(x * x + y * y)
      if (d > 0.5f) {
        val aim = atan2(y, x)
        aimX = cos(aim)
        aimY = sin(aim)
      }
    }
    // The counter starts at 0 with each mount; every step after that is a landing.
    if (flash != flashedAt) {
      startFlash(0f, 0f, true)
      flashedAt = flash
    }
    lens = null
    wake()
    invalidate()
  }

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

  private fun smallness(): Float {
    val ratio = width / max(height, 1).toFloat()
    val t = ((ratio - 2f) / 0.4f).coerceIn(0f, 1f)
    return 1f - t * t * (3f - 2f * t)
  }

  private fun startFlash(x: Float, y: Float, brief: Boolean) {
    // A light that is still bright keeps spreading from where it is: only a fresh one starts small.
    if (glow.x < 0.08f) spread.snap(0f)
    flashX = x.coerceIn(-width / 2f, width / 2f)
    flashY = y.coerceIn(-height / 2f, height / 2f)
    flashBrief = brief
    flashLevel = min(max(glow.x, 0f) + 1f, Glow.STACK)
    flashHold = if (brief) Glow.BRIEF_HOLD else Glow.HOLD
  }

  private fun wake() {
    if (ticking || !isAttachedToWindow) return
    ticking = true
    lastFrame = 0L
    Choreographer.getInstance().postFrameCallback(frame)
  }

  private fun tick(now: Long) {
    val dt = if (lastFrame == 0L) 1f / 60f else ((now - lastFrame) / 1e9f).coerceIn(0f, 1f / 30f)
    lastFrame = now
    val moving = step(dt)
    lens = null
    invalidate()
    if (moving && isAttachedToWindow) {
      Choreographer.getInstance().postFrameCallback(frame)
    } else {
      ticking = false
    }
  }

  /** Advances every spring; true while any still moves. */
  private fun step(dt: Float): Boolean {
    val lightOn = interactive && held
    val clearOn = material.lens && held
    val leanOn = leans && held
    val dropOn = drop
    if (still) {
      var changed = light.snap(if (lightOn) 1f else 0f)
      changed = clear.snap(if (clearOn) 1f else 0f) || changed
      changed = dropping.snap(dropOn) || changed
      changed = glow.snap(0f) || changed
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
    moving = clear.step(if (clearOn) 1f else 0f, PRESS_OMEGA, PRESS_ZETA, dt) || moving
    moving = (if (dropOn > 0f) dropping.step(dropOn, DROP_OUT_OMEGA, DROP_OUT_ZETA, dt) else dropping.step(0f, DROP_IN_OMEGA, DROP_IN_ZETA, dt)) || moving

    val leanTarget = if (leanOn) 1f else 0f
    leanMix += (leanTarget - leanMix) * min(1f, dt * 6f)
    if (abs(leanMix - leanTarget) < 0.002f) leanMix = leanTarget else moving = true

    val small = smallness()
    val flashLit = (glows && held && !flashBrief) || flashHold > 0f
    val holding = flashHold > 0f
    flashHold = max(0f, flashHold - dt)
    val rise = if (flashBrief) Glow.BRIEF_RISE else lerp(Glow.RISE, Glow.RISE_SMALL, small)
    val fade = if (flashBrief) Glow.BRIEF_FADE else Glow.FADE
    val spreadSpeed = if (flashBrief) Glow.BRIEF_SPREAD_SPEED else Glow.SPREAD_SPEED
    val a = glow.step(if (flashLit) flashLevel else 0f, if (flashLit) rise else fade, 1f, dt)
    val b = spread.step(if (flashLit || glow.x > 0.004f) 1f else 0f, spreadSpeed, 1f, dt)
    moving = holding || a || (b && glow.x > 0.004f) || moving
    return moving
  }

  private fun motion(): GlassMotion {
    val density = resources.displayMetrics.density
    val small = smallness()
    val reach = if (flashBrief) {
      Glow.REACH + Glow.SPREAD * spread.x.coerceIn(0f, 1f)
    } else {
      lerp(Glow.REACH, Glow.REACH_SMALL, small) + lerp(Glow.SPREAD, Glow.SPREAD_SMALL, small) * spread.x.coerceIn(0f, 1f)
    }
    val glowing = glow.x > 0.004f
    val size = dropSize * density
    val d = dropping.x
    val showDrop = size > 0f && (d > 0.01f || drop > 0f)
    // The body pulls back as the droplet leaves its end, which settles at the trailing end of the glass, one gap away.
    val pulled = d.coerceIn(0f, 1f)
    val bodyEnd = width / 2f - material.bodyInset * density * pulled
    val gap = max(0f, material.bodyInset * density - size)
    val from = bodyEnd - size / 2f
    val to = width / 2f - size / 2f
    val separating = ((d - 0.55f) / 0.4f).coerceIn(0f, 1f)
    val neck = gap * 2.6f * (1f - separating * separating * (3f - 2f * separating)) + 0.5f * density
    return GlassMotion(
      press = light.x,
      touchX = lightX,
      touchY = lightY,
      clear = clear.x,
      glowX = flashX,
      glowY = flashY,
      glowReach = if (glowing) height * reach else 0f,
      glow = if (glowing) max(0f, glow.x) * Glow.AMOUNT else 0f,
      leanMix = leanMix,
      leanX = aimX,
      leanY = aimY,
      dropX = if (showDrop) lerp(from, to, d) else 0f,
      dropR = if (showDrop) size / 2f * lerp(0.7f, 1f, d.coerceIn(0f, 1f)) else 0f,
      dropK = if (showDrop) neck else 0f,
      bodyPull = if (size > 0f) pulled else 1f,
      neighbors = neighbors,
      melt = MELT_DP * density,
    )
  }

  private fun watch(next: GlassBackdropView?) {
    if (next === backdrop) return
    backdrop?.unwatch(this)
    backdrop = next
    next?.watch(this)
  }

  fun backdropChanged() {
    if (!isShown || alpha == 0f) stale = true else invalidate()
  }

  private fun followBackdrop() {
    // Glass nobody can see has no use for the walks below; setting its alpha back invalidates it, and that finds it again.
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || width == 0 || height == 0 || alpha == 0f || !isShown) return
    if (stale) {
      stale = false
      invalidate()
    }
    // Searching walks the view tree, too much for every frame of a scroll while the last answer still holds.
    var found = backdrop
    if (found == null || !found.isShown || !found.active || searchedAt != GlassRegistry.version) {
      searchedAt = GlassRegistry.version
      found = GlassRegistry.behind(this)
    }
    var x = 0
    var y = 0
    if (found != null) {
      getLocationInWindow(here)
      found.getLocationInWindow(there)
      x = here[0] - there[0]
      y = here[1] - there[1]
    }
    if (found === backdrop && x == offsetX && y == offsetY) return
    watch(found)
    offsetX = x
    offsetY = y
    invalidate()
  }

  /** The glass of its group that is near enough to melt into it, in its own unscaled px. */
  private fun followNeighbors() {
    val name = group
    val next = if (name == null || !merge || width == 0 || height == 0 || !isShown || Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
      emptyList()
    } else {
      val density = resources.displayMetrics.density
      val melt = MELT_DP * density
      getLocationInWindow(here)
      val (sx, sy) = scaleOf(this)
      val centerX = here[0] + width * sx / 2f
      val centerY = here[1] + height * sy / 2f
      val found = ArrayList<Neighbor>(2)
      for (other in GlassGroups.members(name)) {
        if (other === this || other.width == 0 || other.height == 0 || !other.isShown || !other.merge) continue
        other.getLocationInWindow(there)
        val (ox, oy) = scaleOf(other)
        val halfX = other.width * ox / 2f / sx
        val halfY = other.height * oy / 2f / sy
        val x = (there[0] + other.width * ox / 2f - centerX) / sx
        val y = (there[1] + other.height * oy / 2f - centerY) / sy
        val gap = max(abs(x) - halfX - width / 2f, abs(y) - halfY - height / 2f)
        if (gap > melt) continue
        val radius = min(other.material.cornerRadius * density * ox / sx, min(halfX, halfY) - 0.5f).coerceAtLeast(0f)
        found.add(Neighbor(x, y, halfX, halfY, radius))
      }
      found.sortBy { abs(it.x) + abs(it.y) }
      found
    }
    if (next == neighbors) return
    neighbors = next
    lens = null
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    if (width == 0 || height == 0 || alpha == 0f || !isShown) return
    val current = lens ?: resolve().also { lens = it }
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && canvas.isHardwareAccelerated) {
      val behind = backdrop
      val picture = behind?.picture()
      if (behind != null && picture != null) {
        val into = layers ?: LensLayers().also { layers = it }
        into.draw(canvas, picture, current, width, height, offsetX, offsetY, behind.backdropVersion)
        return
      }
    }
    painter.shadow(canvas, current, width, height)
    painter.material(canvas, current, width, height, max(current.cover, 0.92f))
  }

  private fun resolve(): GlassLens {
    val metrics = resources.displayMetrics
    return lensOf(material, width, height, metrics.density, metrics.widthPixels, metrics.heightPixels, motion())
  }
}

/** How much a view is scaled on screen by its own and its parents' transforms. */
private fun scaleOf(view: View): Pair<Float, Float> {
  var x = 1f
  var y = 1f
  var current: View? = view
  while (current != null) {
    x *= current.scaleX
    y *= current.scaleY
    current = current.parent as? View
  }
  return Pair(if (x == 0f) 1f else x, if (y == 0f) 1f else y)
}

private fun lerp(a: Float, b: Float, t: Float) = a + (b - a) * t
