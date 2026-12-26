package expo.modules.grabberxglass

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Shader
import android.os.Build
import android.view.View
import expo.modules.kotlin.AppContext
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.roundToInt

private const val STOPS = 13

/** Over a face of one colour: what `sheened` in GlassShapes.kt does at `along`, as a colour to lay over it. */
internal fun sheenAt(along: Float, sheen: Float): Int {
  val light = sheen * smoothstep(0.35f, 1f, along)
  val shade = 0.45f * sheen * (1f - smoothstep(0f, 0.65f, along))
  val cover = 1f - (1f - shade) * (1f - light)
  if (cover <= 0f) return Color.TRANSPARENT
  val grey = (255f * light / cover).roundToInt()
  return Color.argb((255f * cover).roundToInt(), grey, grey, grey)
}

/** The light of a tilted phone (TiltLight.kt) on a face that is solid and not glass, as a dialog's is. */
class GlassSheenView(context: Context, appContext: AppContext) : PlacedView(context, appContext), TiltLit {
  var cornerRadius = 0f
  var dark = false
  /** How much of the light it takes, from 0 to 1. */
  var sheen = 0f
  private var seen = false
  private val paint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.DITHER_FLAG)

  override val view: View get() = this

  init {
    setWillNotDraw(false)
  }

  fun commit() {
    follow()
    invalidate()
  }

  override fun onWindowVisibilityChanged(visibility: Int) {
    super.onWindowVisibilityChanged(visibility)
    seen = visibility == VISIBLE
    follow()
  }

  private fun follow() {
    if (sheen > 0f && seen && isAttachedToWindow && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) TiltLight.watch(this) else TiltLight.unwatch(this)
  }

  override fun tiltChanged() = invalidate()

  override fun onDraw(canvas: Canvas) {
    val x = TiltLight.x
    val y = TiltLight.y
    val far = hypot(x, y).coerceAtMost(1f)
    if (sheen <= 0f || far <= 0f || width == 0 || height == 0) return
    val much = far * sheen * (if (dark) TILT_SHEEN_DARK else TILT_SHEEN_LIGHT)
    // `along` rises by this much for each px across and down.
    val lean = max(abs(x) + abs(y), 1e-3f)
    val across = x / (lean * width)
    val down = y / (lean * height)
    val steep = across * across + down * down
    val endX = 0.5f * across / steep
    val endY = 0.5f * down / steep
    val middleX = width / 2f
    val middleY = height / 2f
    paint.shader = LinearGradient(
      middleX - endX, middleY - endY, middleX + endX, middleY + endY,
      IntArray(STOPS) { sheenAt(it / (STOPS - 1f), much) }, null, Shader.TileMode.CLAMP,
    )
    val corner = cornerRadius * resources.displayMetrics.density
    canvas.drawRoundRect(0f, 0f, width.toFloat(), height.toFloat(), corner, corner, paint)
  }
}
