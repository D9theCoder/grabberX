package expo.modules.grabberxglass

import android.content.Context
import android.graphics.Canvas
import android.graphics.RenderNode
import android.os.Build
import android.view.View
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView
import java.util.Collections
import java.util.WeakHashMap

/**
 * What glass in front of it can see. While it is active and some glass is looking, its children are drawn through one
 * RenderNode that the glass draws again. Otherwise it is a plain view and costs nothing.
 */
class GlassBackdropView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  private val watchers: MutableSet<GlassSurfaceView> = Collections.newSetFromMap(WeakHashMap())
  private var node: RenderNode? = null

  var active = false
    set(value) {
      if (field == value) return
      field = value
      // Adding and removing both count as a change, so glass looks again whichever way this went.
      if (value && isAttachedToWindow) GlassRegistry.add(this) else GlassRegistry.remove(this)
      if (!value) node = null
      redrawWatchers()
      invalidate()
    }

  init {
    setWillNotDraw(false)
  }

  // React Native places the children; the LinearLayout underneath must not.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (active) GlassRegistry.add(this)
  }

  override fun onDetachedFromWindow() {
    GlassRegistry.remove(this)
    super.onDetachedFromWindow()
  }

  fun watch(surface: GlassSurfaceView) {
    watchers.add(surface)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && picture() == null) invalidate()
  }

  fun unwatch(surface: GlassSurfaceView) {
    watchers.remove(surface)
    // Nothing keeps it up to date from here on, so the next glass to look must get a new one.
    if (watchers.isEmpty()) node = null
  }

  @RequiresApi(Build.VERSION_CODES.S)
  fun picture(): RenderNode? = node?.takeIf { active && it.hasDisplayList() }

  override fun draw(canvas: Canvas) {
    if (!active || watchers.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      !canvas.isHardwareAccelerated || width == 0 || height == 0
    ) {
      super.draw(canvas)
      return
    }
    val into = node ?: RenderNode("GlassBackdrop").also { node = it }
    into.setPosition(0, 0, width, height)
    val recording = into.beginRecording(width, height)
    try {
      super.draw(recording)
    } finally {
      into.endRecording()
    }
    canvas.drawRenderNode(into)
    redrawWatchers()
  }

  // A child that redraws updates its own display list, not ours, so this is how a scroll under the glass is heard of.
  override fun onDescendantInvalidated(child: View, target: View) {
    super.onDescendantInvalidated(child, target)
    if (active) redrawWatchers()
  }

  private fun redrawWatchers() {
    for (surface in watchers) surface.backdropChanged()
  }
}
