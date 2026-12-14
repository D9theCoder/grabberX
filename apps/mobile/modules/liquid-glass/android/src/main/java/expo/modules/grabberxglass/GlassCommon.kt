package expo.modules.grabberxglass

import android.content.Context
import android.view.Choreographer
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.max
import kotlin.math.sin
import kotlin.math.sqrt

/** A view whose children React places; the LinearLayout underneath an ExpoView must not. */
abstract class PlacedView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit
}

/** A view's own animation loop: `step` runs once a frame for as long as it says something still moves. */
internal class FrameClock(private val view: View, private val step: (dt: Float) -> Boolean) : Choreographer.FrameCallback {
  private var ticking = false
  private var last = 0L

  fun wake() {
    if (ticking || !view.isAttachedToWindow) return
    ticking = true
    last = 0L
    Choreographer.getInstance().postFrameCallback(this)
  }

  fun stop() {
    Choreographer.getInstance().removeFrameCallback(this)
    ticking = false
  }

  override fun doFrame(now: Long) {
    val dt = if (last == 0L) 1f / 60f else ((now - last) / 1e9f).coerceIn(1f / 1000f, 1f / 30f)
    last = now
    if (step(dt) && view.isAttachedToWindow) {
      Choreographer.getInstance().postFrameCallback(this)
    } else {
      ticking = false
    }
  }
}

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

internal fun lerp(a: Float, b: Float, t: Float) = a + (b - a) * t

internal fun smoothstep(from: Float, to: Float, value: Float): Float {
  val t = ((value - from) / (to - from)).coerceIn(0f, 1f)
  return t * t * (3f - 2f * t)
}

/** This view and every view it is inside, innermost first. */
internal fun View.upward(): Sequence<View> = generateSequence(this) { it.parent as? View }

/** Whether `view` is this view or inside it, looking no further up than `root`. */
internal fun View.holds(view: View?, root: View): Boolean =
  view?.upward()?.takeWhile { it !== root }?.any { it === this } == true
