package expo.modules.grabberxservices

import android.app.KeyguardManager
import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.os.Build
import android.os.SystemClock
import androidx.biometric.BiometricManager
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.os.bundleOf
import androidx.fragment.app.FragmentActivity
import com.facebook.react.bridge.ReactContext
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** The phone's background parts: download notifications, the app lock and the home screen widget. */
class GrabberxServicesModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw IllegalStateException("No context")

  override fun definition() = ModuleDefinition {
    Name("GrabberxServices")

    Events("onSavingStop")

    OnCreate { Saving.onStop = { reason -> sendEvent("onSavingStop", bundleOf("reason" to reason)) } }

    OnDestroy { Saving.onStop = null }

    // Saving that goes on with the app off the screen (Saving.kt).
    Function("beginSaving") { text: String, done: Int, total: Int ->
      val react = appContext.reactContext as? ReactContext ?: return@Function false
      Saving.begin(react, SavingNote(text, done, total))
      true
    }

    Function("tellSaving") { text: String, done: Int, total: Int -> Saving.tell(context, SavingNote(text, done, total)) }

    Function("endSaving") { Saving.end() }

    AsyncFunction("planSaving") { periodic: Boolean, soon: Boolean, charging: Boolean -> Saving.plan(context, periodic, soon, charging) }

    // Read in one go at start, so the lock can cover the app before its first frame.
    Function("choices") { ServicePrefs(context).choices() }

    Function("setChoice") { key: String, value: String ->
      val prefs = ServicePrefs(context)
      if (!prefs.setChoice(key, value)) return@Function false
      // The widget's choices take effect when the app writes new widget data, right after.
      if (key == ServicePrefs.NOTIFY || key == ServicePrefs.NOTIFY_NEW) RunWatch.schedule(context)
      true
    }

    // The app hands over its PC session on every start; only a different one resets what was seen.
    // Runs on IO because opening AndroidKeyStore and Binder calls to JobScheduler/AppWidgetManager block the JS thread.
    AsyncFunction("setSession") Coroutine { baseUrl: String?, token: String? ->
      withContext(Dispatchers.IO) {
        val prefs = ServicePrefs(context)
        val session = if (baseUrl.isNullOrEmpty() || token.isNullOrEmpty()) null else PcSession(baseUrl.trimEnd('/'), token)
        if (session == null) {
          if (prefs.hasStoredSession()) prefs.setSession(null)
        } else if (!prefs.hasSession(session)) {
          prefs.setSession(session)
        }
        RunWatch.schedule(context, hasSession = session != null)
        PhotoWidgetRenderer.refreshAll(context)
      }
    }

    Function("checkSoon") { seconds: Int -> RunWatch.checkSoon(context, seconds) }

    /** "ready" when the phone has a fingerprint, face or screen lock to ask for; "none" when it could but has none set. */
    Function("lockStatus") { lockStatus() }

    // The app lock measures time away with this: it counts sleep, and setting the clock back doesn't shorten it.
    Function("elapsedRealtime") { SystemClock.elapsedRealtime().toDouble() }

    AsyncFunction("authenticate") { title: String, promise: Promise ->
      val activity = appContext.currentActivity as? FragmentActivity
      if (activity == null || activity.isFinishing) {
        promise.resolve("error:no-activity")
        return@AsyncFunction
      }
      val callback = object : BiometricPrompt.AuthenticationCallback() {
        override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) = promise.resolve("ok")

        override fun onAuthenticationError(code: Int, message: CharSequence) {
          val cancelled = code == BiometricPrompt.ERROR_USER_CANCELED ||
            code == BiometricPrompt.ERROR_NEGATIVE_BUTTON ||
            code == BiometricPrompt.ERROR_CANCELED
          promise.resolve(if (cancelled) "cancelled" else "error:$message")
        }
        // A finger the phone didn't know: the prompt stays up for another try, so nothing to say yet.
      }
      try {
        val prompt = BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
        val info = BiometricPrompt.PromptInfo.Builder()
          .setTitle(title)
          // With the phone's PIN, pattern or password allowed there's no Cancel button to set; Back cancels.
          .setAllowedAuthenticators(BIOMETRIC_WEAK or DEVICE_CREDENTIAL)
          .build()
        prompt.authenticate(info)
      } catch (error: Exception) {
        promise.resolve("error:${error.message}")
      }
    }.runOnQueue(Queues.MAIN)

    // Android 13 and later: a blank card in the recent apps screen instead of what was on screen. Screenshots still work.
    AsyncFunction("hideInRecents") { hidden: Boolean ->
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        appContext.currentActivity?.setRecentsScreenshotEnabled(!hidden)
      }
    }.runOnQueue(Queues.MAIN)

    /** What the widget shows, as JSON the app built from its listing; redraws every widget on the home screen. */
    AsyncFunction("setWidgetData") { json: String ->
      val file = File(context.filesDir, PhotoWidgetRenderer.DATA_FILE)
      val temp = File(context.filesDir, "${PhotoWidgetRenderer.DATA_FILE}.tmp")
      temp.writeText(json)
      if (!temp.renameTo(file)) {
        file.writeText(json)
        temp.delete()
      }
      PhotoWidgetRenderer.refreshAll(context)
    }

    Function("widgetCount") { PhotoWidgetRenderer.ids(context).size }

    /** Asks the launcher to place a widget. False where it can't, and the person adds one from the home screen. */
    Function("addWidget") {
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return@Function false
      val manager = AppWidgetManager.getInstance(context)
      if (!manager.isRequestPinAppWidgetSupported) return@Function false
      manager.requestPinAppWidget(ComponentName(context, PhotoWidget::class.java), null, null)
    }
  }

  private fun lockStatus(): String {
    val result = BiometricManager.from(context).canAuthenticate(BIOMETRIC_WEAK or DEVICE_CREDENTIAL)
    return when (result) {
      BiometricManager.BIOMETRIC_SUCCESS -> "ready"
      BiometricManager.BIOMETRIC_ERROR_NONE_ENROLLED -> "none"
      else -> {
        // Older phones can say no for the pair while a screen lock alone would do.
        val keyguard = context.getSystemService(KeyguardManager::class.java)
        if (keyguard?.isDeviceSecure == true) "ready" else if (keyguard != null) "none" else "unavailable"
      }
    }
  }
}
