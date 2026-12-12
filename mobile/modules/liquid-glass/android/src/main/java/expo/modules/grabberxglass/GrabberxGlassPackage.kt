package expo.modules.grabberxglass

import android.app.Activity
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.view.MotionEvent
import android.view.Window
import expo.modules.core.BasePackage
import expo.modules.core.interfaces.ReactActivityLifecycleListener

class GrabberxGlassPackage : BasePackage() {
  override fun createReactActivityLifecycleListeners(activityContext: Context): List<ReactActivityLifecycleListener> =
    listOf(FastestWhileTouched())
}

/** Long enough for a fling or a spring to finish after the finger has left. */
private const val HOLD_MS = 4000L

// Without asking, many phones hold an app to 60 frames a second whatever their screen can do. Asking all the time
// keeps the screen at its fastest while nothing moves, which drains the battery, so it is asked only around a touch.
private class FastestWhileTouched : ReactActivityLifecycleListener {
  private val handler = Handler(Looper.getMainLooper())
  private var window: Window? = null
  private var fastest = 0
  private val relax = Runnable { ask(0) }

  override fun onResume(activity: Activity) {
    val window = activity.window
    @Suppress("DEPRECATION")
    val display = window.windowManager.defaultDisplay
    val now = display.mode
    fastest = display.supportedModes
      .filter { it.physicalWidth == now.physicalWidth && it.physicalHeight == now.physicalHeight }
      .maxByOrNull { it.refreshRate }?.modeId ?: return
    this.window = window
    val callback = window.callback ?: return
    if (callback !is Watched) window.callback = Watched(callback, ::touched)
    // Coming to the front is itself an animation.
    touched(MotionEvent.ACTION_UP)
  }

  override fun onPause(activity: Activity) {
    handler.removeCallbacks(relax)
    ask(0)
  }

  override fun onDestroy(activity: Activity) {
    handler.removeCallbacks(relax)
    window = null
  }

  private fun touched(action: Int) {
    if (action == MotionEvent.ACTION_DOWN) {
      handler.removeCallbacks(relax)
      ask(fastest)
    } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL) {
      handler.removeCallbacks(relax)
      ask(fastest)
      handler.postDelayed(relax, HOLD_MS)
    }
  }

  /** 0 leaves the rate to the system. */
  private fun ask(mode: Int) {
    val window = window ?: return
    if (window.attributes.preferredDisplayModeId == mode) return
    window.attributes = window.attributes.apply { preferredDisplayModeId = mode }
  }
}

/** The window's own callback, telling us about touches on their way through. */
private class Watched(private val inner: Window.Callback, private val touched: (Int) -> Unit) : Window.Callback by inner {
  override fun dispatchTouchEvent(event: MotionEvent): Boolean {
    touched(event.actionMasked)
    return inner.dispatchTouchEvent(event)
  }
}
