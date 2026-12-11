package expo.modules.grabberxglass

import android.os.Build
import android.view.View
import android.view.ViewGroup
import java.util.Collections
import java.util.WeakHashMap

/**
 * The active backdrops on screen. Glass floating over the whole app (tab bar, menus, sheets) is no sibling of the
 * screen it covers, so it finds the screen's backdrop here. UI thread only.
 */
internal object GlassRegistry {
  private val backdrops: MutableSet<GlassBackdropView> = Collections.newSetFromMap(WeakHashMap())
  private val chain = ArrayList<View>(48)
  private val surfaceAt = IntArray(2)
  private val backdropAt = IntArray(2)

  /** Goes up whenever a backdrop comes, goes or is switched, which is when glass has to search again. */
  var version = 0
    private set

  fun add(backdrop: GlassBackdropView) {
    backdrops.add(backdrop)
    version++
  }

  fun remove(backdrop: GlassBackdropView) {
    backdrops.remove(backdrop)
    version++
  }

  /**
   * The backdrop a piece of glass looks at: one under it that is drawn before it and never one it is inside, so glass
   * can't end up drawing itself. The closest relative wins; between equals, the one on top.
   */
  fun behind(surface: View): GlassBackdropView? {
    if (backdrops.isEmpty()) return null
    chain.clear()
    var view: View? = surface
    while (view != null) {
      chain.add(view)
      view = view.parent as? View
    }
    surface.getLocationInWindow(surfaceAt)

    var best: GlassBackdropView? = null
    var bestDepth = -1
    var bestPosition = -1
    var bestNesting = Int.MAX_VALUE
    for (backdrop in backdrops) {
      if (!backdrop.active || backdrop.rootView !== surface.rootView || !backdrop.isShown) continue
      if (!overlaps(backdrop, surface) || chain.contains(backdrop)) continue

      var branch: View = backdrop
      var parent = branch.parent as? View
      var nesting = 0
      while (parent != null && !chain.contains(parent)) {
        branch = parent
        parent = branch.parent as? View
        nesting++
      }
      val shared = parent as? ViewGroup ?: continue
      val at = chain.indexOf(shared)
      if (at <= 0 || !visible(backdrop)) continue
      val position = drawPosition(shared, branch)
      if (position >= drawPosition(shared, chain[at - 1])) continue

      val depth = chain.size - at
      val closer = depth > bestDepth ||
        (depth == bestDepth && (position > bestPosition || (position == bestPosition && nesting < bestNesting)))
      if (closer) {
        best = backdrop
        bestDepth = depth
        bestPosition = position
        bestNesting = nesting
      }
    }
    return best
  }

  private fun overlaps(backdrop: View, surface: View): Boolean {
    backdrop.getLocationInWindow(backdropAt)
    return surfaceAt[0] < backdropAt[0] + backdrop.width && surfaceAt[0] + surface.width > backdropAt[0] &&
      surfaceAt[1] < backdropAt[1] + backdrop.height && surfaceAt[1] + surface.height > backdropAt[1]
  }

  private fun visible(view: View): Boolean {
    var current: View? = view
    while (current != null) {
      if (current.alpha < 0.01f) return false
      current = current.parent as? View
    }
    return true
  }

  private fun drawPosition(parent: ViewGroup, child: View): Int {
    val index = parent.indexOfChild(child)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      for (position in 0 until parent.childCount) {
        if (parent.getChildDrawingOrder(position) == index) return position
      }
    }
    return index
  }
}
