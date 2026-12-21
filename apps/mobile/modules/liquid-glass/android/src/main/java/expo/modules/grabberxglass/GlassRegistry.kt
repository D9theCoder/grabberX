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
/** How far up from a piece of glass its own local backdrop can be: a few views of the same control. */
private const val LOCAL_LEVELS = 6

internal object GlassRegistry {
  private val backdrops: MutableSet<GlassBackdropView> = Collections.newSetFromMap(WeakHashMap())
  private val chain = ArrayList<View>(48)
  private val surfaceAt = IntArray(2)
  private val backdropAt = IntArray(2)

  /** Goes up whenever a backdrop comes, goes or is switched, which is when glass has to search again. */
  var version = 0
    private set

  private var lookedAt = -1L
  private var placed = 0

  /**
   * Screens slide and fade as one replaces another, which changes the backdrop a piece of glass is over without any
   * coming or going. Looked at once a frame; a change counts as one, so all glass searches again.
   */
  fun follow(frame: Long) {
    if (frame == lookedAt) return
    lookedAt = frame
    var now = 1
    for (backdrop in backdrops) {
      val shown = backdrop.isShown && backdrop.upward().all { it.alpha >= 0.01f }
      backdrop.getLocationInWindow(backdropAt)
      now = 31 * now + backdropAt[0]
      now = 31 * now + backdropAt[1]
      now = 31 * now + if (shown) 1 else 0
      now = 31 * now + ((backdrop.parent as? ViewGroup)?.indexOfChild(backdrop) ?: -1)
    }
    if (now == placed) return
    placed = now
    version++
  }

  fun add(backdrop: GlassBackdropView) {
    if (backdrop.local) backdrops.remove(backdrop) else backdrops.add(backdrop)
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
    beside(surface)?.let { return it }
    if (backdrops.isEmpty()) return null
    chain.clear()
    chain.addAll(surface.upward())
    surface.getLocationInWindow(surfaceAt)

    var best: GlassBackdropView? = null
    var bestDepth = -1
    var bestPosition = -1
    var bestNesting = Int.MAX_VALUE
    for (backdrop in backdrops) {
      if (!backdrop.active || backdrop.rootView !== surface.rootView || !backdrop.isShown) continue
      if (!holdsMiddle(backdrop, surface) || chain.contains(backdrop)) continue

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
      if (at <= 0 || !visible(backdrop, shared)) continue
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

  /** The local backdrop of the control this glass is part of. */
  private fun beside(surface: View): GlassBackdropView? {
    var branch = surface
    repeat(LOCAL_LEVELS) {
      val parent = branch.parent as? ViewGroup ?: return null
      for (i in 0 until parent.childCount) {
        val child = parent.getChildAt(i)
        if (child !== branch && child is GlassBackdropView && child.local && child.active && child.isShown) return child
      }
      branch = parent
    }
    return null
  }

  /** A screen part way in counts once it is under the middle of the glass. */
  private fun holdsMiddle(backdrop: View, surface: View): Boolean {
    backdrop.getLocationInWindow(backdropAt)
    val x = surfaceAt[0] + surface.width / 2
    val y = surfaceAt[1] + surface.height / 2
    return x >= backdropAt[0] && x < backdropAt[0] + backdrop.width && y >= backdropAt[1] && y < backdropAt[1] + backdrop.height
  }

  /**
   * Whether nothing below `shared` fades `view` away. A fade on `shared` or above takes the glass along with it, and
   * glass that first looks while its controls are still fading in must not pass over its own backdrop for good.
   */
  private fun visible(view: View, shared: View): Boolean = view.upward().takeWhile { it !== shared }.all { it.alpha >= 0.01f }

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
