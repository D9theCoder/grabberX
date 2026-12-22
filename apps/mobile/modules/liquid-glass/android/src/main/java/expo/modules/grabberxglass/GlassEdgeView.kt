package expo.modules.grabberxglass

import android.content.Context
import android.graphics.BlendMode
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.Shader
import android.os.Build
import android.view.ViewTreeObserver
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.max

/** The page is blurred at a quarter of its size, which doesn't show in something this soft. */
private const val SCALE = 4

/**
 * The page scrolling up under a floating header, out of focus: sharp at the bottom of this view and softer the nearer it
 * gets to the top. It needs Android 12 and draws nothing before that.
 */
class GlassEdgeView(context: Context, appContext: AppContext) : PlacedView(context, appContext), BackdropWatcher {
  /** Deviation of the blur at the top, dp. */
  var blur = 0f
    set(value) {
      if (field == value) return
      field = value
      layers = null
      invalidate()
    }

  private var layers: EdgeLayers? = null
  private var backdrop: GlassBackdropView? = null
  private var searchedAt = -1
  private val viewMap = ViewMap()
  private val toBackdrop = Matrix()
  private val reach = PageReach()
  private val values = FloatArray(9)
  private val seen = FloatArray(9)

  // Screens slide and scroll without redrawing this view, so each frame asks where the backdrop is now.
  private val follow = ViewTreeObserver.OnPreDrawListener {
    if (width > 0 && height > 0 && isShown) followBackdrop()
    true
  }

  init {
    setWillNotDraw(false)
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    viewTreeObserver.addOnPreDrawListener(follow)
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(follow)
    watch(null)
    searchedAt = -1
    layers = null
    super.onDetachedFromWindow()
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    layers = null
  }

  override fun backdropChanged() = invalidate()

  private fun watch(next: GlassBackdropView?) {
    if (next === backdrop) return
    backdrop?.unwatch(this)
    backdrop = next
    next?.watch(this)
  }

  private fun followBackdrop() {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return
    GlassRegistry.follow(drawingTime)
    val before = backdrop
    if (searchedAt != GlassRegistry.version) {
      watch(GlassRegistry.behind(this))
      searchedAt = GlassRegistry.version
    }
    val found = backdrop
    if (found != null) viewMap.between(found, this, toBackdrop) else toBackdrop.reset()
    toBackdrop.getValues(values)
    if (found === before && values.indices.all { abs(values[it] - seen[it]) < 0.01f }) return
    values.copyInto(seen)
    invalidate()
  }

  override fun onDraw(canvas: Canvas) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S || !canvas.isHardwareAccelerated || width == 0 || height == 0 || blur <= 0f) return
    val into = layers ?: EdgeLayers(width, height, blur * resources.displayMetrics.density).also { layers = it }
    val picture = backdrop?.picture(reach.of(toBackdrop, 0f, 0f, width.toFloat(), (height + into.room).toFloat())) ?: return
    into.draw(canvas, picture, toBackdrop)
  }
}

/** Two blurs of one small picture of the page, each fading out downwards, the strong one first. */
@RequiresApi(Build.VERSION_CODES.S)
private class EdgeLayers(private val width: Int, private val height: Int, sigma: Float) {
  private val levels = listOf(Level(sigma * 0.3f, 0.55f, 1f), Level(sigma, 0.2f, 0.85f))
  /** Room below, so the blur takes in what is about to scroll under it. */
  val room = ceil(sigma * 3f).toInt()
  private val page = RenderNode("GlassEdgePage")

  fun draw(canvas: Canvas, picture: RenderNode, toBackdrop: Matrix) {
    val smallWidth = (width + SCALE - 1) / SCALE
    val smallHeight = (height + room + SCALE - 1) / SCALE
    page.setPosition(0, 0, smallWidth, smallHeight)
    val small = page.beginRecording(smallWidth, smallHeight)
    small.scale(1f / SCALE, 1f / SCALE)
    small.concat(toBackdrop)
    small.drawRenderNode(picture)
    page.endRecording()
    canvas.save()
    canvas.clipRect(0, 0, width, height)
    canvas.scale(SCALE.toFloat(), SCALE.toFloat())
    for (level in levels) level.draw(canvas, smallWidth, smallHeight)
    canvas.restore()
  }

  /** Whole down to `from` and gone at `to`, both a share of the height. Faded while small, as the fade is as soft as the blur. */
  private inner class Level(sigma: Float, from: Float, to: Float) {
    private val soft = RenderNode("GlassEdgeBlur")
    private val faded = RenderNode("GlassEdgeFade").apply { setUseCompositingLayer(true, null) }
    private val mask = Paint().apply {
      blendMode = BlendMode.DST_IN
      val steps = 6
      val alphas = IntArray(steps + 1) { Color.argb(1f - smoothstep(0f, 1f, it / steps.toFloat()), 0f, 0f, 0f) }
      shader = LinearGradient(0f, from * height / SCALE, 0f, to * height / SCALE, alphas, null, Shader.TileMode.CLAMP)
    }

    init {
      // Skia turns a radius into a deviation of 0.57735 × radius + 0.5.
      val radius = max(0.1f, (sigma / SCALE - 0.5f) / 0.57735f)
      soft.setRenderEffect(RenderEffect.createBlurEffect(radius, radius, Shader.TileMode.CLAMP))
    }

    fun draw(canvas: Canvas, smallWidth: Int, smallHeight: Int) {
      soft.setPosition(0, 0, smallWidth, smallHeight)
      soft.beginRecording(smallWidth, smallHeight).drawRenderNode(page)
      soft.endRecording()

      faded.setPosition(0, 0, smallWidth, smallHeight)
      val into = faded.beginRecording(smallWidth, smallHeight)
      into.drawRenderNode(soft)
      into.drawRect(0f, 0f, smallWidth.toFloat(), smallHeight.toFloat(), mask)
      faded.endRecording()
      canvas.drawRenderNode(faded)
    }
  }
}
