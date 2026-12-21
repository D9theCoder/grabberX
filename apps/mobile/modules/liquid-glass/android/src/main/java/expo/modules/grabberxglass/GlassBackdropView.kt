package expo.modules.grabberxglass

import android.content.Context
import android.graphics.Canvas
import android.graphics.RenderNode
import android.os.Build
import android.view.View
import androidx.annotation.RequiresApi
import expo.modules.kotlin.AppContext
import java.util.Collections
import java.util.WeakHashMap

/** A view that shows what a backdrop holds, and hears when that may have changed. */
internal interface BackdropWatcher {
  fun backdropChanged()
}

/**
 * What glass in front of it can see. While it is active and some glass is looking, its children are drawn through one
 * RenderNode that the glass draws again. Otherwise it is a plain view and costs nothing.
 */
class GlassBackdropView(context: Context, appContext: AppContext) : PlacedView(context, appContext) {
  private val watchers: MutableSet<BackdropWatcher> = Collections.newSetFromMap(WeakHashMap())
  private var node: RenderNode? = null

  /**
   * Goes up whenever what the backdrop shows may have changed: a child drew, it was switched on or resized, or its
   * picture was recorded again. Glass compares it with the one its layers were made for, so a frame in which nothing
   * behind it changed draws the layers it already has.
   */
  var backdropVersion = 0L
    private set

  /** The watchers have heard of a change since the picture was last recorded, so recording it needs no second word. */
  private var told = false

  var active = false
    set(value) {
      if (field == value) return
      field = value
      register()
      if (!value) node = null
      behindChanged()
      invalidate()
    }

  /** Only for the glass beside it, such as a switch's track for its knob. It then costs no other glass a search as it scrolls. */
  var local = false
    set(value) {
      if (field == value) return
      field = value
      register()
    }

  /**
   * "back" or "front" for the labels a lens track paints into its lens: recorded but never drawn on screen, and no
   * backdrop for glass to find. Null for an ordinary backdrop.
   */
  var ghost: String? = null
    set(value) {
      if (field == value) return
      field = value
      register()
      invalidate()
    }

  private fun register() {
    if (active && ghost == null && isAttachedToWindow) GlassRegistry.add(this) else GlassRegistry.remove(this)
  }

  /** Draws what this backdrop holds into `canvas`, at its own coordinates. */
  fun paint(canvas: Canvas) {
    val picture = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && canvas.isHardwareAccelerated) picture() else null
    if (picture != null) canvas.drawRenderNode(picture) else super.draw(canvas)
  }

  init {
    setWillNotDraw(false)
  }

  override fun onSizeChanged(w: Int, h: Int, oldw: Int, oldh: Int) {
    super.onSizeChanged(w, h, oldw, oldh)
    if (active) behindChanged()
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    register()
  }

  override fun onDetachedFromWindow() {
    GlassRegistry.remove(this)
    super.onDetachedFromWindow()
  }

  internal fun watch(surface: BackdropWatcher) {
    watchers.add(surface)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S && picture() == null) invalidate()
  }

  internal fun unwatch(surface: BackdropWatcher) {
    watchers.remove(surface)
    // Nothing keeps it up to date from here on, so the next glass to look must get a new one.
    if (watchers.isEmpty()) node = null
  }

  @RequiresApi(Build.VERSION_CODES.S)
  fun picture(): RenderNode? = node?.takeIf { active && it.hasDisplayList() }

  override fun draw(canvas: Canvas) {
    val heard = told
    told = false
    if (!active || watchers.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.S ||
      !canvas.isHardwareAccelerated || width == 0 || height == 0
    ) {
      if (ghost == null) super.draw(canvas)
      return
    }
    val into = node ?: RenderNode("GlassBackdrop").also {
      // Drawn into a texture once a frame, which the screen and every piece of glass then draw. React Native's views
      // don't clip their children, so without it each piece of glass replays every view behind it for each of its
      // layers: a list of small rows under eight pieces of glass took most of every frame of a scroll.
      it.setUseCompositingLayer(true, null)
      node = it
    }
    into.setPosition(0, 0, width, height)
    val recording = into.beginRecording(width, height)
    try {
      super.draw(recording)
    } finally {
      into.endRecording()
    }
    backdropVersion++
    if (ghost == null) canvas.drawRenderNode(into)
    // A scroll has told the glass before this frame; telling it again from inside the draw only asks for one more.
    if (!heard) redrawWatchers()
  }

  // A child that redraws updates its own display list, not ours, so this is how a scroll under the glass is heard of.
  override fun onDescendantInvalidated(child: View, target: View) {
    super.onDescendantInvalidated(child, target)
    if (active) behindChanged()
  }

  /** Something behind the glass changed: tell it, once for however many children drew before the next frame. */
  private fun behindChanged() {
    backdropVersion++
    if (told) return
    told = true
    redrawWatchers()
  }

  private fun redrawWatchers() {
    for (surface in watchers) surface.backdropChanged()
  }
}
