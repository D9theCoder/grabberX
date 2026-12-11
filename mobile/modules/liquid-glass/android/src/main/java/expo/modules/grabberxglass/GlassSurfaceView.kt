package expo.modules.grabberxglass

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.os.Build
import android.view.ViewTreeObserver
import android.view.animation.DecelerateInterpolator
import android.view.animation.OvershootInterpolator
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import kotlin.math.max

/** How long the light of a press takes to come up and to sink back, as on the PC (LIGHT in engine.ts). */
private const val RISE_MS = 240L
private const val FADE_MS = 420L

/**
 * One piece of glass. It has no children: it lies behind what React draws on it. It redraws when what is behind it
 * changes, when it moves over its backdrop, and when its own look changes, and at no other time.
 */
class GlassSurfaceView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  internal val material = GlassMaterial()
  var interactive = false
  var held = false
  /** Where the finger came down, in dp from the top left of the window. */
  var touchX = 0f
  var touchY = 0f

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

  private var press = 0f
  private var pressTarget = 0f
  private var animator: ValueAnimator? = null
  private var lightX = 0f
  private var lightY = 0f

  // Reanimated and scrolling move views without redrawing them, so each frame asks where the glass is now.
  private val follow = ViewTreeObserver.OnPreDrawListener {
    followBackdrop()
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
  }

  override fun onDetachedFromWindow() {
    viewTreeObserver.removeOnPreDrawListener(follow)
    watch(null)
    animator?.cancel()
    press = 0f
    pressTarget = 0f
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
    val target = if (interactive && held) 1f else 0f
    if (target != pressTarget) {
      pressTarget = target
      if (target > 0f) {
        getLocationInWindow(here)
        val density = resources.displayMetrics.density
        lightX = touchX * density - here[0] - width / 2f
        lightY = touchY * density - here[1] - height / 2f
      }
      animatePress(target)
    }
    lens = null
    invalidate()
  }

  private fun animatePress(target: Float) {
    animator?.cancel()
    animator = ValueAnimator.ofFloat(press, target).apply {
      duration = if (target > 0f) RISE_MS else FADE_MS
      interpolator = if (target > 0f) OvershootInterpolator(1.2f) else DecelerateInterpolator(1.5f)
      addUpdateListener {
        press = it.animatedValue as Float
        lens = null
        invalidate()
      }
      start()
    }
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
    return lensOf(
      material,
      width,
      height,
      metrics.density,
      metrics.widthPixels,
      metrics.heightPixels,
      press.coerceIn(0f, 1f),
      lightX,
      lightY,
    )
  }
}
