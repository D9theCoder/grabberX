package expo.modules.grabberxdrive

import android.content.Context
import android.net.ConnectivityManager
import android.os.Build
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject

/**
 * Google Drive without the PC (ADR-37). JavaScript carries the PC's sealed answer here unopened and gets back only what
 * isn't secret: no token, client secret or key ever crosses.
 */
class GrabberxDriveModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw IllegalStateException("No context")

  override fun definition() = ModuleDefinition {
    Name("GrabberxDrive")

    /** Reading a file bit by bit through `DriveProvider` came with Android 8. */
    Function("supported") { Build.VERSION.SDK_INT >= Build.VERSION_CODES.O }
    Function("authority") { "${context.packageName}.drive" }

    AsyncFunction("state") Coroutine { -> onDisk { state() } }
    AsyncFunction("publicKey") Coroutine { -> onDisk { Drive.of(context).vault.publicKey() } }
    AsyncFunction("accept") Coroutine { ephemeral: String, nonce: String, data: String ->
      onDisk {
        Drive.of(context).run {
          vault.accept(ephemeral, nonce, data)
          api.forget()
        }
        state()
      }
    }
    /** Previews to fetch ahead, in order, in place of the last list. */
    AsyncFunction("prefetch") Coroutine { uris: List<String> -> onDisk { Drive.of(context).prefetch(uris) } }

    /** Whether the network in use costs nothing by the megabyte, as Wi-Fi usually doesn't. */
    Function("unmetered") {
      val connectivity = context.getSystemService(ConnectivityManager::class.java)
      connectivity != null && !connectivity.isActiveNetworkMetered
    }

    AsyncFunction("forget") Coroutine { everything: Boolean -> onDisk { Drive.of(context).forget(everything) } }

    /** A page of what is on Drive, or `{ error }`: "expired", "limited", "offline" or "failed". */
    AsyncFunction("list") Coroutine { pageToken: String? ->
      onDisk {
        val drive = Drive.of(context)
        try {
          if (pageToken == null) drive.prune()
          drive.list(pageToken).toString()
        } catch (error: IOException) {
          val why = when {
            error is ExpiredException -> "expired"
            error is DriveStatusException -> if (error.status == 429 || error.status == 403) "limited" else "failed"
            else -> "offline"
          }
          JSONObject().put("error", why).toString()
        }
      }
    }
  }

  private suspend fun <T> onDisk(work: () -> T): T = withContext(Dispatchers.IO) { work() }

  /** Null without a grant. */
  private fun state(): String? {
    val drive = Drive.of(context)
    val grant = drive.vault.grant() ?: return null
    return JSONObject()
      .put("id", grant.id)
      .put("rootFolderId", grant.json.getString("rootFolderId"))
      .put("hidden", grant.json.getJSONArray("hidden"))
      .put("expired", drive.api.expired)
      .toString()
  }
}
