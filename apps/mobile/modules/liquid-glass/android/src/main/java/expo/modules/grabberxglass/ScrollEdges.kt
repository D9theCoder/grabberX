package expo.modules.grabberxglass

import android.os.SystemClock
import android.view.ViewGroup
import com.facebook.react.views.scroll.ReactScrollView
import com.facebook.react.views.scroll.ReactScrollViewHelper
import com.facebook.react.views.scroll.ScrollEventType
import java.util.WeakHashMap

/** Longer than Android takes to let a stretched page go again. */
private const val RELAXED_MS = 1000L
/** A drag that another view takes over never says that it ended. */
private const val DRAG_MS = 10_000L

/**
 * Whether Android may be stretching a scroll view: pulled or flung past its first or last row, it draws the whole view
 * stretched, and only that drawing has it.
 *
 * Being at an end is not enough to tell. Every page starts at its top, so each one that opened was drawn whole for the
 * glass over it, frame after frame while it came in: the very cost that the strips of `PageBands` take away.
 * UI thread only.
 */
internal object ScrollEdges : ReactScrollViewHelper.ScrollListener {
  private class Touch(var dragging: Boolean, var at: Long)

  private val touched = WeakHashMap<ViewGroup, Touch>()
  private var following = false

  fun follow() {
    if (following) return
    following = true
    // React Native keeps only a weak reference, and this object is never let go of.
    ReactScrollViewHelper.addScrollListener(this)
  }

  fun mayStretch(view: ReactScrollView): Boolean {
    if (view.scrollY > 0 && view.canScrollVertically(1)) return false
    val touch = touched[view] ?: return false
    return SystemClock.uptimeMillis() - touch.at < if (touch.dragging) DRAG_MS else RELAXED_MS
  }

  override fun onScroll(scrollView: ViewGroup?, scrollEventType: ScrollEventType?, xVelocity: Float, yVelocity: Float) {
    if (scrollView !is ReactScrollView) return
    val touch = touched.getOrPut(scrollView) { Touch(false, 0) }
    touch.at = SystemClock.uptimeMillis()
    when (scrollEventType) {
      ScrollEventType.BEGIN_DRAG -> touch.dragging = true
      ScrollEventType.END_DRAG -> touch.dragging = false
      else -> Unit
    }
  }

  override fun onLayout(scrollView: ViewGroup?) = Unit
}
