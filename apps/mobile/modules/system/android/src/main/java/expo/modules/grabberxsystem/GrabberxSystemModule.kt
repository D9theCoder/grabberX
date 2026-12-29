package expo.modules.grabberxsystem

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.PowerManager
import android.os.VibrationEffect
import android.os.Vibrator
import android.os.VibratorManager
import androidx.core.content.ContextCompat
import androidx.core.os.bundleOf
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import kotlin.concurrent.thread
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext

/** What the app needs from Android that no library gives it. */
class GrabberxSystemModule : Module() {
  private var powerReceiver: BroadcastReceiver? = null
  private var networkCallback: ConnectivityManager.NetworkCallback? = null
  private val transfers by lazy { Transfers() }

  override fun definition() = ModuleDefinition {
    Name("GrabberxSystem")

    Events("onShare", "onPowerSaving", "onOnline")

    View(LoadingShapeView::class) {
      Prop("tone") { view: LoadingShapeView, value: Int? -> view.color = value ?: 0 }
    }

    View(KeptScreenView::class) {}

    View(WaveProgressView::class) {
      Prop("tone") { view: WaveProgressView, value: Int? -> view.color = value ?: 0 }
      Prop("track") { view: WaveProgressView, value: Int? -> view.track = value ?: 0 }
      Prop("fraction") { view: WaveProgressView, value: Float? -> view.fraction = value ?: 0f }
    }

    // The names in a folder and nothing else. expo-file-system builds a URI and asks the disk about every entry, which
    // held up each start for a phone with thousands saved.
    Function("fileNames") { uri: String -> File(Uri.parse(uri).path!!).list()?.toList() ?: emptyList<String>() }

    // Same as `fileNames`, off the JS thread so startup can list offline folders in parallel with reading the listing.
    AsyncFunction("fileNamesAsync") Coroutine { uri: String ->
      withContext(Dispatchers.IO) { File(Uri.parse(uri).path!!).list()?.toList() ?: emptyList<String>() }
    }

    // What folders hold, each counted whole. Off the thread the other modules share: a cache can hold thousands of files.
    AsyncFunction("folderBytes") Coroutine { uris: List<String> ->
      withContext(Dispatchers.IO) {
        uris.map { uri -> File(Uri.parse(uri).path!!).walkTopDown().filter { it.isFile }.sumOf { it.length() }.toDouble() }
      }
    }

    // Saving to this phone, many files at a time (Transfers).
    AsyncFunction("transferFile") Coroutine { id: String, url: String, fileUri: String, headers: Map<String, String> ->
      suspendCancellableCoroutine<Double> { continuation ->
        continuation.invokeOnCancellation { transfers.cancel(id) }
        transfers.start(id, url, File(Uri.parse(fileUri).path!!), headers) { result ->
          continuation.resumeWith(result.map { it.toDouble() })
        }
      }
    }
    Function("cancelTransfer") { id: String -> transfers.cancel(id) }
    Function("forgetTransfer") { id: String -> transfers.forget(id) }

    Function("takeSharedText") { takeSharedText(appContext.currentActivity?.intent) }

    // Shared to while the app is already open.
    OnNewIntent { intent -> takeSharedText(intent)?.let { sendEvent("onShare", bundleOf("text" to it)) } }

    Function("isPowerSaving") { isPowerSaving() }

    // For offline saving that waits for a charger or for a network that isn't metered. Asked every few seconds while
    // it waits, so no receiver is kept for them.
    Function("isCharging") { isCharging() }
    Function("isUnmetered") { isUnmetered() }

    // With `onOnline`, so the app turns to what is saved on the phone rather than waiting for requests to fail.
    Function("isOnline") { isOnline() }

    // Android 12's dynamic color: the palettes the phone made from its wallpaper, for the Material 3 look.
    Function("dynamicColors") { dynamicColors() }

    // Real distinct haptic strengths using Android VibrationEffect primitives / full amplitude range.
    Function("haptic") { feel: String -> performHaptic(feel) }

    // After the PC didn't answer in time: the next request then doesn't wait on the same dead connection. A request that
    // was just given up takes a moment to let go of it.
    AsyncFunction("dropConnections") Coroutine { ->
      withContext(Dispatchers.IO) {
        delay(100)
        PcConnections.drop()
      }
    }

    // The pins of the PCs this phone is paired with, which HTTPS to them is checked against (PcTrust, ADR-18).
    Function("setTrustedPcs") { pins: List<String> ->
      val context = appContext.reactContext ?: return@Function false
      PcTrust.setPins(context, pins)
      PcTrust.active()
    }

    OnCreate {
      val context = appContext.reactContext ?: return@OnCreate
      // Already done as the process started (GrabberxSystemPackage); this is for a build where that didn't run.
      PcTrust.install(context)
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
      watchNetwork()
    }

    OnDestroy {
      powerReceiver?.let { appContext.reactContext?.unregisterReceiver(it) }
      powerReceiver = null
      networkCallback?.let { callback -> runCatching { connectivity()?.unregisterNetworkCallback(callback) } }
      networkCallback = null
    }
  }

  private fun connectivity() = appContext.reactContext?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager

  /** A network that says it has internet and that Android has found it on: a router without any doesn't count. */
  private fun reachesInternet(capabilities: NetworkCapabilities?): Boolean =
    capabilities != null &&
      capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) &&
      capabilities.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED)

  /** Null when Android can't say. */
  private fun isOnline(): Boolean? {
    val manager = connectivity() ?: return null
    return try {
      reachesInternet(manager.getNetworkCapabilities(manager.activeNetwork))
    } catch (_: SecurityException) {
      null
    }
  }

  private fun watchNetwork() {
    val manager = connectivity() ?: return
    val callback = object : ConnectivityManager.NetworkCallback() {
      private var last: Boolean? = isOnline()

      // Android calls back for every change of signal strength; only a change of the answer is passed on.
      private fun tell(online: Boolean) {
        if (online == last) return
        last = online
        sendEvent("onOnline", bundleOf("online" to online))
      }

      override fun onCapabilitiesChanged(network: Network, capabilities: NetworkCapabilities) = tell(reachesInternet(capabilities))

      override fun onLost(network: Network) = tell(false)

      // Another network, as from Wi-Fi to mobile data: what was open went over the one before.
      override fun onAvailable(network: Network) {
        thread { PcConnections.drop() }
      }
    }
    try {
      manager.registerDefaultNetworkCallback(callback)
      networkCallback = callback
    } catch (_: RuntimeException) {
      // Too many callbacks in the app, or no permission: the app goes by its own requests.
    }
  }

  /** Null when Android can't say. */
  private fun isCharging(): Boolean? {
    val manager = appContext.reactContext?.getSystemService(Context.BATTERY_SERVICE) as? BatteryManager ?: return null
    return manager.isCharging
  }

  /** Whether the network in use costs nothing by the megabyte, as Wi-Fi usually doesn't. Null when Android can't say. */
  private fun isUnmetered(): Boolean? {
    val manager = appContext.reactContext?.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return null
    return try {
      !manager.isActiveNetworkMetered
    } catch (_: SecurityException) {
      null
    }
  }

  private fun isPowerSaving(): Boolean =
    (appContext.reactContext?.getSystemService(Context.POWER_SERVICE) as? PowerManager)?.isPowerSaveMode == true

  private fun performHaptic(feel: String) {
    val context = appContext.reactContext ?: return
    val vibrator = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      (context.getSystemService(Context.VIBRATOR_MANAGER_SERVICE) as? VibratorManager)?.defaultVibrator
    } else {
      @Suppress("DEPRECATION")
      context.getSystemService(Context.VIBRATOR_SERVICE) as? Vibrator
    } ?: return
    if (!vibrator.hasVibrator()) return
    try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
        val supportsTick = vibrator.areAllPrimitivesSupported(VibrationEffect.Composition.PRIMITIVE_TICK)
        val supportsClick = vibrator.areAllPrimitivesSupported(VibrationEffect.Composition.PRIMITIVE_CLICK)
        val supportsLowTick = Build.VERSION.SDK_INT >= Build.VERSION_CODES.S &&
          vibrator.areAllPrimitivesSupported(VibrationEffect.Composition.PRIMITIVE_LOW_TICK)
        if (supportsTick && supportsClick) {
          val effect = when (feel) {
            "soft" -> VibrationEffect.startComposition()
              .addPrimitive(if (supportsLowTick) VibrationEffect.Composition.PRIMITIVE_LOW_TICK else VibrationEffect.Composition.PRIMITIVE_TICK, 0.25f)
              .compose()
            "light" -> VibrationEffect.startComposition()
              .addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 0.55f)
              .compose()
            "medium" -> VibrationEffect.startComposition()
              .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 0.78f)
              .compose()
            "firm" -> VibrationEffect.startComposition()
              .addPrimitive(VibrationEffect.Composition.PRIMITIVE_CLICK, 1.0f)
              .addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 0.65f, 12)
              .compose()
            else -> VibrationEffect.startComposition()
              .addPrimitive(VibrationEffect.Composition.PRIMITIVE_TICK, 0.55f)
              .compose()
          }
          vibrator.vibrate(effect)
          return
        }
      }
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
        val (durationMs, amplitude) = when (feel) {
          "soft" -> 10L to 40
          "light" -> 16L to 105
          "medium" -> 26L to 185
          "firm" -> 40L to 255
          else -> 16L to 105
        }
        val amp = if (vibrator.hasAmplitudeControl()) amplitude else VibrationEffect.DEFAULT_AMPLITUDE
        vibrator.vibrate(VibrationEffect.createOneShot(durationMs, amp))
      } else {
        val durationMs = when (feel) {
          "soft" -> 10L
          "light" -> 18L
          "medium" -> 28L
          "firm" -> 42L
          else -> 18L
        }
        @Suppress("DEPRECATION")
        vibrator.vibrate(durationMs)
      }
    } catch (_: RuntimeException) {
      // Missing permission or hardware error; never crash on haptic feedback.
    }
  }

  /**
   * The phone's palettes by name, `accent1_600` to `#rrggbb`, read from the system's own colors
   * (`android.R.color.system_accent1_600` and the rest). Null before Android 12, which has none.
   */
  private fun dynamicColors(): Map<String, String>? {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.S) return null
    val context = appContext.reactContext ?: return null
    val ids = dynamicColorIds(context)
    val colors = LinkedHashMap<String, String>(ids.size * 2)
    for ((key, id) in ids) {
      val rgb = ContextCompat.getColor(context, id) and 0xffffff
      colors[key] = "#" + rgb.toString(16).padStart(6, '0')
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

  companion object {
    @Volatile private var cachedColorIds: List<Pair<String, Int>>? = null

    /** Resource ids of Android's system palettes never change within a process, so look them up once. */
    private fun dynamicColorIds(context: Context): List<Pair<String, Int>> {
      cachedColorIds?.let { return it }
      val found = mutableListOf<Pair<String, Int>>()
      val resources = context.resources
      fun add(resource: String, key: String) {
        val id = resources.getIdentifier(resource, "color", "android")
        if (id != 0) found.add(key to id)
      }
      for (palette in listOf("accent1", "accent2", "accent3", "neutral1", "neutral2")) {
        for (shade in listOf(0, 10, 50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000)) {
          add("system_${palette}_$shade", "${palette}_$shade")
        }
      }
      // Android 14 also names the colour roles themselves, among them the surface tones the palettes above don't hold.
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
        for (role in ROLES) {
          for (theme in listOf("light", "dark")) add("system_${role}_$theme", "role_${role}_$theme")
        }
      }
      cachedColorIds = found
      return found
    }

    /** Android 14's colour roles (`android.R.color.system_<role>_light` and `_dark`) that the Material 3 look uses. */
    private val ROLES = listOf(
      "primary", "on_primary", "primary_container", "on_primary_container",
      "secondary", "on_secondary", "secondary_container", "on_secondary_container",
      "tertiary", "tertiary_container", "on_tertiary_container",
      "error", "on_error", "error_container", "on_error_container",
      "surface", "on_surface", "surface_variant", "on_surface_variant",
      "surface_container_lowest", "surface_container_low", "surface_container", "surface_container_high", "surface_container_highest",
      "outline", "outline_variant",
    )
  }
}
