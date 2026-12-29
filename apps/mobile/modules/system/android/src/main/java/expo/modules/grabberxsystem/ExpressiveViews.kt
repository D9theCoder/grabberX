package expo.modules.grabberxsystem

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.os.SystemClock
import android.view.View
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * Material 3 Expressive's loading indicator: one shape that turns while it changes into the next. Drawn here and not in
 * JavaScript, because it is on the screen just when the app is busy. With Android's animations off it is a still shape.
 */
class LoadingShapeView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
  private val path = Path()
  private var began = 0L

  var color: Int
    get() = paint.color
    set(value) {
      paint.color = value
      invalidate()
    }

  init {
    setWillNotDraw(false)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    began = SystemClock.uptimeMillis()
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val moving = ValueAnimator.areAnimatorsEnabled()
    val at = LoadingShapes.at(if (moving) SystemClock.uptimeMillis() - began else 0L)
    val reach = min(width, height) / 2f
    path.rewind()
    for (point in 0 until LoadingShapes.POINTS) {
      val angle = 2 * PI * point / LoadingShapes.POINTS
      val far = reach * at.radius(angle)
      val x = width / 2f + (far * kotlin.math.cos(angle + at.turn)).toFloat()
      val y = height / 2f + (far * sin(angle + at.turn)).toFloat()
      if (point == 0) path.moveTo(x, y) else path.lineTo(x, y)
    }
    path.close()
    canvas.drawPath(path, paint)
    if (moving) postInvalidateOnAnimation()
  }
}

/** Material 3 Expressive's linear progress: what is done is a wave that travels, then a gap, the rest, and a dot at the end. */
class WaveProgressView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val density = context.resources.displayMetrics.density
  private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply {
    style = Paint.Style.STROKE
    strokeCap = Paint.Cap.ROUND
    strokeJoin = Paint.Join.ROUND
    strokeWidth = STROKE * density
  }
  private val path = Path()
  private var shown = -1f
  private var drawn = 0L

  var color = 0
    set(value) {
      field = value
      invalidate()
    }
  var track = 0
    set(value) {
      field = value
      invalidate()
    }
  var fraction = 0f
    set(value) {
      field = value.coerceIn(0f, 1f)
      invalidate()
    }

  init {
    setWillNotDraw(false)
  }

  override fun onDraw(canvas: Canvas) {
    super.onDraw(canvas)
    val moving = ValueAnimator.areAnimatorsEnabled()
    val now = SystemClock.uptimeMillis()
    shown = if (shown < 0f || !moving) fraction else WaveShape.follow(shown, fraction, now - drawn)
    drawn = now
    val rtl = layoutDirection == View.LAYOUT_DIRECTION_RTL
    if (rtl) canvas.scale(-1f, 1f, width / 2f, 0f)
    val middle = height / 2f
    val cap = STROKE * density / 2
    val end = cap + (width - 2 * cap) * shown
    val rest = end + (GAP + STROKE) * density
    line.color = track
    if (rest < width - cap) canvas.drawLine(rest, middle, width - cap, middle, line)
    line.color = color
    if (shown < 1f) canvas.drawPoint(width - cap, middle, line)
    if (shown > 0f) {
      val swing = AMPLITUDE * density * WaveShape.swing(shown)
      val phase = if (moving) (now % PERIOD_MS) / PERIOD_MS.toFloat() else 0f
      val step = max(1f, density)
      path.rewind()
      var x = cap
      while (x < end) {
        val y = middle + swing * WaveShape.height(x / (WAVELENGTH * density) - phase)
        if (path.isEmpty) path.moveTo(x, y) else path.lineTo(x, y)
        x += step
      }
      val y = middle + swing * WaveShape.height(end / (WAVELENGTH * density) - phase)
      if (path.isEmpty) path.moveTo(end, y)
      path.lineTo(end, y)
      canvas.drawPath(path, line)
      if (moving && (swing > 0f || abs(shown - fraction) > 0f)) postInvalidateOnAnimation()
    } else if (moving && shown != fraction) {
      postInvalidateOnAnimation()
    }
  }

  private companion object {
    // LinearProgressIndicatorTokens of Compose Material 3, dp.
    const val STROKE = 4f
    const val AMPLITUDE = 3f
    const val WAVELENGTH = 40f
    const val GAP = 4f
    const val PERIOD_MS = 1000L
  }
}
