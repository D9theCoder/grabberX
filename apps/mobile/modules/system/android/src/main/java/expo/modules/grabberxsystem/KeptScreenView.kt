package expo.modules.grabberxsystem

import android.content.Context
import com.facebook.react.uimanager.PointerEvents
import com.facebook.react.uimanager.ReactPointerEventsView
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.views.ExpoView

/**
 * Holds a screen that stays in the view tree while another covers it (ui/kept-screens.tsx). At no opacity it is invisible to Android
 * too, with all in it: `isShown` is false there, so glass, the tilt light and moving pictures stop, and nothing is recorded or can be
 * touched. Unlike a view that is gone it keeps its size, so coming back costs no layout. The opacity may be animated on this side.
 */
class KeptScreenView(context: Context, appContext: AppContext) : ExpoView(context, appContext), ReactPointerEventsView {
  /** React Native looks for what a finger touches by place alone, invisible views too: one that said nothing here took every tap meant for the screen under it. */
  override val pointerEvents: PointerEvents
    get() = if (visibility == VISIBLE) PointerEvents.BOX_NONE else PointerEvents.NONE

  override fun setAlpha(alpha: Float) {
    super.setAlpha(alpha)
    visibility = if (alpha == 0f) INVISIBLE else VISIBLE
  }

  // React Native places everything in it.
  override fun onMeasure(widthMeasureSpec: Int, heightMeasureSpec: Int) {
    setMeasuredDimension(MeasureSpec.getSize(widthMeasureSpec), MeasureSpec.getSize(heightMeasureSpec))
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) = Unit
}
