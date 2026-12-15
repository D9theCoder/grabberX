package expo.modules.grabberxsystem

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import androidx.core.content.ContextCompat
import androidx.core.os.bundleOf
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File

/** What the app needs from Android that no library gives it. */
class GrabberxSystemModule : Module() {
  private var powerReceiver: BroadcastReceiver? = null

  override fun definition() = ModuleDefinition {
    Name("GrabberxSystem")

    Events("onShare", "onPowerSaving")

    // The names in a folder and nothing else. expo-file-system builds a URI and asks the disk about every entry, which
    // held up each start for a phone with thousands saved.
    Function("fileNames") { uri: String -> File(Uri.parse(uri).path!!).list()?.toList() ?: emptyList<String>() }

    Function("takeSharedText") { takeSharedText(appContext.currentActivity?.intent) }

    // Shared to while the app is already open.
    OnNewIntent { intent -> takeSharedText(intent)?.let { sendEvent("onShare", bundleOf("text" to it)) } }

    Function("isPowerSaving") { isPowerSaving() }

    // Android 12's dynamic color: the palettes the phone made from its wallpaper, for the Material 3 look.
    Function("dynamicColors") { dynamicColors() }

    OnCreate {
      val context = appContext.reactContext ?: return@OnCreate
      val receiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
          sendEvent("onPowerSaving", bundleOf("saving" to isPowerSaving()))
        }
      }
      ContextCompat.registerReceiver(
        context,
        receiver,
        IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED),
        ContextCompat.RECEIVER_NOT_EXPORTED,
      )
      powerReceiver = receiver
    }

    OnDestroy {
      powerReceiver?.let { appContext.reactContext?.unregisterReceiver(it) }
      powerReceiver = null
    }
  }

  private fun isPowerSaving(): Boolean =
    (appContext.reactContext?.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isPowerSaveMode == true

  /**
   * The phone's palettes by name, `accent1_600` to `#rrggbb`, read from the system's own colors
   * (`android.R.color.system_accent1_600` and the rest). Null before Android 12, which has none.
   */
  private fun dynamicColors(): Map<String, String>? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
    val context = appContext.reactContext ?: return null
    val colors = mutableMapOf<String, String>()
    for (palette in listOf("accent1", "accent2", "accent3", "neutral1", "neutral2")) {
      for (shade in listOf(0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000)) {
        val name = "${palette}_$shade"
        val id = context.resources.getIdentifier("system_$name", "color", "android")
        if (id == 0) continue
        colors[name] = String.format("#%06x", ContextCompat.getColor(context, id) and 0xffffff)
      }
    }
    return colors
  }

  /** The text another app shared, once: reading it takes it off the intent, so it isn't handled again. */
  private fun takeSharedText(intent: Intent?): String? {
    if (intent?.action != Intent.ACTION_SEND || intent.type?.startsWith("text/") != true) return null
    // Opening the app again from the recent apps list hands back the old intent.
    if (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY != 0) return null
    val text = intent.getStringExtra(Intent.EXTRA_TEXT) ?: return null
    intent.removeExtra(Intent.EXTRA_TEXT)
    return text
  }
}
