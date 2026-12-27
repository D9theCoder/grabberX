package expo.modules.grabberxglass

import android.content.Context
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewGroup
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout
import expo.modules.kotlin.AppContext
import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sign
import kotlin.math.sqrt

/** PRESS_SCALE, HOVER_GROW and MAX_GROW_PX in engine.ts and glass-layer.tsx. */
private const val PRESS_SCALE = 0.08f
private const val HOVER_SCALE = 0.04f
private const val HOVER_GROW = 0.08f
private const val MAX_GROW_DP = 6f

/** SPRINGS.hoverX and hoverY: width and height bounce out of step, so the glass wobbles like a drop. */
private const val HOVER_X_OMEGA = 17f
private const val HOVER_X_ZETA = 0.42f
private const val HOVER_Y_OMEGA = 12f
private const val HOVER_Y_ZETA = 0.34f

/** PULSE, PULSE_KICK and PULSE_BEND in glass-layer.tsx: a quick tap still swells and wobbles the glass. */
private const val PULSE_SECONDS = 0.16f
private const val PULSE_KICK_X = 24f
private const val PULSE_KICK_Y = 20f
private const val BEND_AMOUNT = 0.5f
private const val BEND_IN = 30f
private const val BEND_OUT = 5f
private const val BEND_EVEN = 4f
private const val BEND_BACK = 12f

/** PULL in engine.ts: held glass follows the finger a little way through a rubber band, stretched like gel. */
private object Pull {
  const val SMALL_UNTIL = 72f
  const val SMALL_REACH = 4f
  const val SMALL_REACH_PER = 0.15f
  const val REACH = 3f
  const val REACH_PER = 0.04f
  const val REACH_MAX = 10f
  const val RESISTANCE = 0.55f
  const val FOLLOW = 0.18f
  const val FOLLOW_PER = 5e-4f
  const val RELEASE = 0.5f
  const val RELEASE_BOUNCE = 0.42f
  const val STRETCH = 0.5f
  const val STRETCH_PER_SPEED = 7e-5f
  const val STRETCH_PER_DRIFT = 5e-5f
  const val SMALL_STRETCH_MAX = 0.2f
  const val STRETCH_MAX = 0.12f
  const val DRIFT_IN = 12f
  const val DRIFT_OUT = 10f
}

/** Held this long without moving, the glass has the finger, and a page under it no longer scrolls with it. */
private const val HELD_MS = 160L

private fun rubberBand(offset: Float, limit: Float, resistance: Float) =
  if (limit > 0f) sign(offset) * limit * (1f - 1f / (abs(offset) * resistance / limit + 1f)) else 0f

/**
 * A pressed glass button, moved as glass-layer.tsx and PULL in engine.ts move one: the whole button swells a little and
 * follows a held finger, while its glass wobbles and lights up. It watches the finger on its way to the children, so
 * their own presses work as ever. On a page that scrolls, a swipe that starts on it still scrolls the page, while a
 * finger that rested first pulls the glass, as it does everywhere else.
 */
class GlassPressView(context: Context, appContext: AppContext) : PlacedView(context, appContext) {
  /** Settings → Glass → Stretch: off, the glass only lights up. */
  var stretch = true
  var pull = true
  var still = false
  /** Each change has the glass answer once, as if a pointer passed over it: its menu has just gone back in (SETTLE in glass-popup.tsx). */
  var nods: Int? = null
    set(value) {
      if (field != null && value != field && !down) {
        nod = PULSE_SECONDS
        clock.wake()
      }
      field = value
    }
  /**
   * Seconds left as under a pointer. A press ends here too: on the PC the pointer still rests on the button it has let go of, so the
   * swell goes down in two steps, the second swinging past rest. A finger is gone at once, and the glass came down in one hurried step.
   */
  private var nod = 0f

  private val grow = Spring(1f)
  private val wobbleX = Spring()
  private val wobbleY = Spring()
  private val pullX = Spring()
  private val pullY = Spring()
  private var driftX = 0f
  private var driftY = 0f
  private var bend = 0f
  private var bendFrom = 0f
  /** The content has been stretched and not yet set straight. */
  private var bent = false
  /** Seconds left of a tap's minimum swell. */
  private var settle = 0f
  private var wasHeld = false
  private var cancelled = false

  private var down = false
  private var downAt = 0L
  private var startX = 0f
  private var startY = 0f
  private var nowX = 0f
  private var nowY = 0f
  /** Where the button rested on screen when pressed, and where it rested on the last frame, px. */
  private var restX = 0f
  private var restY = 0f
  private var lastX = 0f
  private var lastY = 0f
  private val here = IntArray(2)

  private val slop = ViewConfiguration.get(context).scaledTouchSlop
  /** The page was told to leave the finger alone. */
  private var kept = false
  private var refresher: SwipeRefreshLayout? = null
  private val keepFinger = Runnable {
    if (!down || kept) return@Runnable
    kept = true
    parent?.requestDisallowInterceptTouchEvent(true)
    // Pulling to refresh doesn't ask that question, so it is turned off for as long as the glass is held.
    refresher = scroller()?.takeIf { it.isEnabled && !it.isRefreshing }?.also { it.isEnabled = false }
  }

  private val clock = FrameClock(this, ::step)

  init {
    clipChildren = false
    clipToPadding = false
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    when (event.actionMasked) {
      MotionEvent.ACTION_DOWN -> begin(event)
      MotionEvent.ACTION_MOVE -> move(event)
      MotionEvent.ACTION_UP -> end(cancelled = false)
      MotionEvent.ACTION_CANCEL -> end(cancelled = true)
    }
    val handled = super.dispatchTouchEvent(event)
    // Keep hearing about a finger that landed between the children.
    return handled || event.actionMasked == MotionEvent.ACTION_DOWN
  }

  private fun surface(): GlassSurfaceView? = find(this)

  private fun find(group: ViewGroup): GlassSurfaceView? {
    for (i in 0 until group.childCount) {
      val child = group.getChildAt(i)
      if (child is GlassSurfaceView) return child
    }
    for (i in 0 until group.childCount) {
      val child = group.getChildAt(i)
      if (child is ViewGroup && child !is GlassPressView) find(child)?.let { return it }
    }
    return null
  }

  private fun scroller(): SwipeRefreshLayout? {
    var up = parent
    while (up != null && up !is SwipeRefreshLayout) up = up.parent
    return up as? SwipeRefreshLayout
  }

  private fun giveFingerBack() {
    removeCallbacks(keepFinger)
    refresher?.isEnabled = true
    refresher = null
    if (!kept) return
    kept = false
    parent?.requestDisallowInterceptTouchEvent(false)
  }

  /** The middle of the button on screen with the pull taken off. */
  private fun rest(): Pair<Float, Float> {
    getLocationOnScreen(here)
    return Pair(here[0] + width * scaleX / 2f - translationX, here[1] + height * scaleY / 2f - translationY)
  }

  private fun begin(event: MotionEvent) {
    down = true
    cancelled = false
    nod = 0f
    downAt = SystemClock.uptimeMillis()
    settle = PULSE_SECONDS
    startX = event.rawX
    startY = event.rawY
    nowX = startX
    nowY = startY
    val (x, y) = rest()
    restX = x
    restY = y
    lastX = x
    lastY = y
    driftX = 0f
    driftY = 0f
    surface()?.let { it.drive(event.x - it.left - it.width / 2f, event.y - it.top - it.height / 2f) }
    if (pull && stretch && !still) postDelayed(keepFinger, HELD_MS)
    clock.wake()
  }

  private fun move(event: MotionEvent) {
    if (!down) return
    nowX = event.rawX
    nowY = event.rawY
    if (!kept && max(abs(nowX - startX), abs(nowY - startY)) > slop) removeCallbacks(keepFinger)
    surface()?.let { it.driveTo(event.x - it.left - it.width / 2f, event.y - it.top - it.height / 2f) }
    clock.wake()
  }

  private fun end(cancelled: Boolean) {
    giveFingerBack()
    if (!down) return
    down = false
    if (cancelled) {
      settle = 0f
      this.cancelled = true
    } else if (SystemClock.uptimeMillis() - downAt < PULSE_SECONDS * 1000 && stretch && !still) {
      wobbleX.v += PULSE_KICK_X
      wobbleY.v += PULSE_KICK_Y
    }
    clock.wake()
  }

  private fun step(dt: Float): Boolean {
    val density = resources.displayMetrics.density
    val pulsing = settle > 0f
    settle = max(0f, settle - dt)
    val held = down || settle > 0f
    if (wasHeld && !held && !cancelled) nod = PULSE_SECONDS
    wasHeld = held
    val nodding = nod > 0f
    nod = max(0f, nod - dt)
    val surface = surface()
    if (!held) surface?.letGo()
    if (still || !stretch) {
      reset(surface)
      return held
    }

    val w = max(width, 1) / density
    val h = max(height, 1) / density
    val most = 2f * MAX_GROW_DP / w
    val swollen = min(PRESS_SCALE, most)
    val target = 1f + if (held) swollen else if (nodding) min(HOVER_SCALE, most) else 0f
    val hover = if (held || nodding) 1f else 0f
    var moving = grow.step(target, PRESS_OMEGA, PRESS_ZETA, dt)
    moving = wobbleX.step(hover, HOVER_X_OMEGA, HOVER_X_ZETA, dt) || moving
    moving = wobbleY.step(hover, HOVER_Y_OMEGA, HOVER_Y_ZETA, dt) || moving

    bend = (bend + ((if (pulsing) 1f else 0f) - bend) * min(1f, dt * if (pulsing) BEND_IN else BEND_OUT)).coerceIn(0f, 1f)
    if (!pulsing && bend < 0.004f) bend = 0f
    bendFrom = (bendFrom + (hover - bendFrom) * min(1f, dt * if (hover > bendFrom) BEND_EVEN else BEND_BACK)).coerceIn(0f, 1f)

    val (stretchX, stretchY, pulling) = stepPull(w, h, density, dt)
    moving = pulling || moving

    scaleX = grow.x * stretchX
    scaleY = grow.x * stretchY
    translationX = pullX.x * density
    translationY = pullY.x * density
    surface?.swell(height * HOVER_GROW * wobbleX.x / grow.x, height * HOVER_GROW * wobbleY.x / grow.x)
    bendContent(surface, w, h)

    return held || nodding || moving || bend > 0f
  }

  /** How far the button has come after the finger, stretched along the way and thinned across it. */
  private fun stepPull(w: Float, h: Float, density: Float, dt: Float): Triple<Float, Float, Boolean> {
    val size = max(w, h)
    val small = size <= Pull.SMALL_UNTIL
    var targetX = 0f
    var targetY = 0f
    if (down && pull) {
      val (x, y) = rest()
      // Small glass follows the finger from where it pressed; larger glass only once the finger is past its edge.
      val dx = if (small) nowX - startX - (x - restX) else nowX - nowX.coerceIn(x - width / 2f, x + width / 2f)
      val dy = if (small) nowY - startY - (y - restY) else nowY - nowY.coerceIn(y - height / 2f, y + height / 2f)
      val limit = if (small) Pull.SMALL_REACH + Pull.SMALL_REACH_PER * size else min(Pull.REACH_MAX, Pull.REACH + Pull.REACH_PER * size)
      targetX = rubberBand(dx / density, limit, Pull.RESISTANCE)
      targetY = rubberBand(dy / density, limit, Pull.RESISTANCE)
      driftX += ((x - lastX) / density / dt - driftX) * min(1f, dt * Pull.DRIFT_IN)
      driftY += ((y - lastY) / density / dt - driftY) * min(1f, dt * Pull.DRIFT_IN)
      lastX = x
      lastY = y
    } else {
      driftX = if (abs(driftX) < 1f) 0f else driftX * exp(-dt * Pull.DRIFT_OUT)
      driftY = if (abs(driftY) < 1f) 0f else driftY * exp(-dt * Pull.DRIFT_OUT)
    }
    val omega = if (down) TAU / (Pull.FOLLOW + Pull.FOLLOW_PER * size) else TAU / Pull.RELEASE
    val zeta = if (down) 1f else 1f - Pull.RELEASE_BOUNCE
    var moving = pullX.step(targetX, omega, zeta, dt)
    moving = pullY.step(targetY, omega, zeta, dt) || moving
    val most = if (small) Pull.SMALL_STRETCH_MAX else Pull.STRETCH_MAX
    fun along(spring: Spring, length: Float, drift: Float) =
      min(most, Pull.STRETCH * abs(spring.x) / length + Pull.STRETCH_PER_SPEED * abs(spring.v) + Pull.STRETCH_PER_DRIFT * abs(drift))
    val kx = along(pullX, w, driftX)
    val ky = along(pullY, h, driftY)
    return Triple((1f + kx) / sqrt(1f + ky), (1f + ky) / sqrt(1f + kx), moving || driftX != 0f || driftY != 0f)
  }

  /** While a tap's swell lasts, what is on the glass stretches with it, by half as much. */
  private fun bendContent(surface: GlassSurfaceView?, w: Float, h: Float) {
    if (bend == 0f && !bent) return
    bent = bend != 0f
    val by = bend * BEND_AMOUNT * 2f * HOVER_GROW
    val sx = 1f + by * (wobbleX.x - bendFrom) * h / w
    val sy = 1f + by * (wobbleY.x - bendFrom)
    for (i in 0 until childCount) {
      val child = getChildAt(i)
      if (child.holds(surface, this)) continue
      // About the middle of the button, not of the child.
      child.pivotX = width / 2f - child.left
      child.pivotY = height / 2f - child.top
      child.scaleX = if (bend == 0f) 1f else sx
      child.scaleY = if (bend == 0f) 1f else sy
    }
  }

  private fun reset(surface: GlassSurfaceView?) {
    grow.snap(1f)
    wobbleX.snap(0f)
    wobbleY.snap(0f)
    pullX.snap(0f)
    pullY.snap(0f)
    driftX = 0f
    driftY = 0f
    bend = 0f
    scaleX = 1f
    scaleY = 1f
    translationX = 0f
    translationY = 0f
    surface?.swell(0f, 0f)
    bendContent(surface, 1f, 1f)
  }

  override fun onDetachedFromWindow() {
    clock.stop()
    giveFingerBack()
    down = false
    settle = 0f
    nod = 0f
    wasHeld = false
    surface()?.letGo()
    reset(surface())
    super.onDetachedFromWindow()
  }
}
