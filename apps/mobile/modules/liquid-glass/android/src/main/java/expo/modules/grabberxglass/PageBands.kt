package expo.modules.grabberxglass

import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.RectF
import android.graphics.RenderNode
import android.os.Build
import android.view.View
import android.view.ViewGroup
import androidx.annotation.RequiresApi
import com.facebook.react.views.scroll.ReactScrollView
import com.facebook.react.views.swiperefresh.ReactSwipeRefreshLayout
import com.facebook.react.views.view.ReactViewGroup
import expo.modules.kotlin.views.ExpoView
import kotlin.math.max
import kotlin.math.min

/** A strip grows in steps of this many px, so glass that swells a little doesn't record it again. */
private const val STEP = 32
/** Glass taller than this, dp, is a menu or a sheet. It has a strip of its own, or the header's would be as tall. */
private const val TALL_DP = 220f
/** A menu grows by many px a frame, and each new height is a new texture: its strip goes by this share of the page. */
private const val TALL_STEPS = 8
/** Strips closer than this, px, are one. */
private const val NEAR = 64
/** Kept for glass that has not drawn for a while, in versions of the backdrop: a few seconds of scrolling. */
private const val FORGET = 1200L
/** How far a view may draw outside its own box, dp, besides what React says of it: a shadow. */
private const val SLACK_DP = 32f
/** A fade that has ended can stop a hair short of 1, which no pixel shows. */
private const val OPAQUE = 0.998f
/** Android's own names, which a release build keeps. */
private val DRAWING = setOf("draw", "onDraw", "dispatchDraw", "drawChild", "onDrawForeground", "getChildDrawingOrder")
/** What reading the methods of a class said of it. For every page together: it takes a moment, just as a new page comes in. */
private val placing = HashMap<Class<*>, Boolean>()

/**
 * The strips of a page that glass looks at: the rows under the header and under the tab bar, say.
 *
 * Android walks every view of a picture again for each place that draws it, in every frame, before it draws anything.
 * With the whole page in the picture, a grid of a thousand views under eight pieces of glass took half of a 120 Hz frame
 * for that walk alone. A strip holds only the rows that reach into it.
 */
@RequiresApi(Build.VERSION_CODES.S)
internal class PageBands(private val page: ViewGroup, private val drawView: (Canvas, View) -> Unit) {
  private class Band(val tall: Boolean, var top: Int, var bottom: Int) {
    // A compositing layer: drawn into a texture once, which every piece of glass over the strip then draws.
    val node = RenderNode("GlassBand").apply { setUseCompositingLayer(true, null) }
    var version = -1L
    /** What glass has asked for since it was last recorded. The next recording is that tall, so a strip shrinks again. */
    var wantTop = top
    var wantBottom = bottom
  }

  private val bands = ArrayList<Band>(2)
  private val slack = SLACK_DP * page.resources.displayMetrics.density
  private val tallAt = TALL_DP * page.resources.displayMetrics.density
  private val bounds = RectF()

  init {
    ScrollEdges.follow()
  }

  /** The page from `top` to `bottom` px, in the page's own coordinates. */
  fun picture(top: Float, bottom: Float, version: Long): RenderNode {
    val tall = bottom - top > tallAt
    val step = if (tall) max(STEP, page.height / TALL_STEPS) else STEP
    val from = (Math.floorDiv(top.toInt() - 1, step) * step).coerceIn(0, page.height - 1)
    val to = (Math.floorDiv(bottom.toInt() + step, step) * step).coerceIn(from + 1, page.height)
    val band = bands.firstOrNull { it.tall == tall && from <= it.bottom + NEAR && to >= it.top - NEAR } ?: Band(tall, from, to).also { bands.add(it) }
    if (band.version != version) {
      band.top = min(from, band.wantTop)
      band.bottom = min(max(to, band.wantBottom), page.height)
      band.wantTop = from
      band.wantBottom = to
      band.version = version
      record(band)
      bands.removeAll { version - it.version > FORGET }
    } else {
      band.wantTop = min(band.wantTop, from)
      band.wantBottom = max(band.wantBottom, to)
      if (from < band.top || to > band.bottom || !band.node.hasDisplayList()) {
        band.top = min(band.top, from)
        band.bottom = max(band.bottom, to)
        record(band)
      }
    }
    return band.node
  }

  /** Whether glass looks at any of the page from `top` to `bottom`. */
  fun reach(top: Float, bottom: Float): Boolean =
    bands.isEmpty() || bands.any { bottom + slack >= min(it.top, it.wantTop) && top - slack <= max(it.bottom, it.wantBottom) }

  private fun record(band: Band) {
    val height = band.bottom - band.top
    band.node.setPosition(0, band.top, page.width, band.bottom)
    val canvas = band.node.beginRecording(page.width, height)
    try {
      canvas.translate(0f, -band.top.toFloat())
      page.background?.draw(canvas)
      drawInside(canvas, page, band.top.toFloat(), band.bottom.toFloat())
    } finally {
      band.node.endRecording()
    }
  }

  /** The children of `group` that reach into `top` to `bottom`, which are in its own coordinates. */
  private fun drawInside(canvas: Canvas, group: ViewGroup, top: Float, bottom: Float) {
    for (i in 0 until group.childCount) {
      val child = group.getChildAt(i) ?: continue
      if (child.visibility != View.VISIBLE || child.alpha == 0f) continue
      if (child.width > 0 && child.height > 0) {
        placeOf(child, bounds)
        if (bounds.bottom + slack < top || bounds.top - slack > bottom) continue
      }
      // A gesture's own view has no size: its children are laid out as if it weren't there.
      val tall = child.height > 1.5f * (bottom - top) || child.width == 0 || child.height == 0
      if (child is ViewGroup && tall && opens(child)) {
        val y = child.top + child.translationY
        val saved = canvas.save()
        canvas.translate(child.left + child.translationX, y)
        if (child !is ReactViewGroup || child.overflow.let { it != null && it != "visible" }) canvas.clipRect(0, 0, child.width, child.height)
        canvas.translate(-child.scrollX.toFloat(), -child.scrollY.toFloat())
        drawInside(canvas, child, top - y + child.scrollY, bottom - y + child.scrollY)
        canvas.restoreToCount(saved)
      } else {
        drawView(canvas, child)
      }
    }
  }

  /** The box a view and what spills out of it take up in its parent. */
  private fun placeOf(view: View, into: RectF) {
    into.set(0f, 0f, view.width.toFloat(), view.height.toFloat())
    if (view is ReactViewGroup) {
      val inset = view.overflowInset
      into.left = min(into.left, inset.left.toFloat())
      into.top = min(into.top, inset.top.toFloat())
      into.right = max(into.right, view.width - inset.right.toFloat())
      into.bottom = max(into.bottom, view.height - inset.bottom.toFloat())
    }
    if (!view.matrix.isIdentity) view.matrix.mapRect(into)
    into.offset(view.left.toFloat(), view.top.toFloat())
  }

  /**
   * Whether a view draws nothing itself and only places its children, so they can be drawn without it. Any other view is
   * drawn whole, which is never wrong, only slower.
   */
  private fun opens(view: ViewGroup): Boolean {
    if (view.background != null || view.foreground != null || view.alpha < OPAQUE || view.animation != null) return false
    if (view.getTag(com.facebook.react.R.id.filter) != null || view.layerType != View.LAYER_TYPE_NONE || view.clipToOutline || view.clipBounds != null) return false
    if (view.scaleX != 1f || view.scaleY != 1f || view.rotation != 0f || view.rotationX != 0f || view.rotationY != 0f) return false
    val plain = when (view) {
      // Pulled past its end, Android stretches the scroll view itself.
      is ReactScrollView -> !ScrollEdges.mayStretch(view)
      // Its spinner lies over the list, whatever their order.
      is ReactSwipeRefreshLayout -> (0 until view.childCount).count { view.getChildAt(it).visibility == View.VISIBLE } == 1
      // One of the app's own, such as the one that keeps each view of the Library (KeptScreenView).
      is ReactViewGroup, is ExpoView -> placesOnly(view.javaClass)
      else -> false
    }
    return plain && (0 until view.childCount).none { view.getChildAt(it).run { visibility == View.VISIBLE && z != 0f } }
  }

  /** A view of React's own, or one made from it that leaves the drawing alone, as a gesture's is. An SVG doesn't. */
  private fun placesOnly(type: Class<*>): Boolean = placing.getOrPut(type) {
    generateSequence(type) { it.superclass }
      .takeWhile { it != ReactViewGroup::class.java && it != ExpoView::class.java }
      .none { own -> own.declaredMethods.any { it.name in DRAWING } }
  }
}

/** The part of the page that a box of glass covers, as top and bottom in the page's coordinates. */
internal class PageReach {
  private val inverse = Matrix()
  private val box = RectF()

  /** `toBackdrop` takes the page's coordinates into the glass's own, where its layers go from `left`, `top` to `right`, `bottom`. */
  fun of(toBackdrop: Matrix, left: Float, top: Float, right: Float, bottom: Float): RectF? {
    if (!toBackdrop.invert(inverse)) return null
    box.set(left, top, right, bottom)
    inverse.mapRect(box)
    return box
  }
}
