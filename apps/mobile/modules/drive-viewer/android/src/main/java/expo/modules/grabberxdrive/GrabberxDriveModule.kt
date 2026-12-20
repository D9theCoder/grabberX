package expo.modules.grabberxdrive

import android.content.Context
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

    /** Where Drive's list of changes starts now, or `{ error }` as for `list`. */
    AsyncFunction("startToken") Coroutine { ->
      onDisk {
        try {
          JSONObject().put("token", Drive.of(context).startToken()).toString()
        } catch (error: IOException) {
          JSONObject().put("error", problemOf(error)).toString()
        }
      }
    }

    /** A page of what changed on Drive since `pageToken`, or `{ error }`: as for `list`, and "stale" for a start Google no longer knows. */
    AsyncFunction("changes") Coroutine { pageToken: String ->
      onDisk {
        val drive = Drive.of(context)
        try {
          drive.prune()
          drive.changes(pageToken).toString()
        } catch (error: IOException) {
          val stale = error is DriveStatusException && error.status in setOf(400, 404, 410)
          JSONObject().put("error", if (stale) "stale" else problemOf(error)).toString()
        }
      }
    }

    /** Previews to fetch ahead, in order, in place of the last list. */
    AsyncFunction("prefetch") Coroutine { uris: List<String> -> onDisk { Drive.of(context).prefetch(uris) } }

    /** What opened files ("files") and previews ("thumbs") take in the cache, and the most each may. */
    AsyncFunction("room") Coroutine { ->
      onDisk {
        val drive = Drive.of(context)
        JSONObject().apply {
          for (kind in Drive.Room.entries) put(kind.key, JSONObject().put("bytes", drive.bytesOf(kind)).put("limit", drive.limitOf(kind)))
        }.toString()
      }
    }
    AsyncFunction("setRoom") Coroutine { kind: String, bytes: Double -> onDisk { Drive.of(context).setLimit(roomOf(kind), bytes.toLong()) } }
    AsyncFunction("emptyRoom") Coroutine { kind: String -> onDisk { Drive.of(context).empty(roomOf(kind)) } }

    AsyncFunction("forget") Coroutine { everything: Boolean -> onDisk { Drive.of(context).forget(everything) } }

    /** A page of what is on Drive, or `{ error }`: "expired", "limited", "offline" or "failed". */
    AsyncFunction("list") Coroutine { pageToken: String? ->
      onDisk {
        val drive = Drive.of(context)
        try {
          if (pageToken == null) drive.prune()
          drive.list(pageToken).toString()
        } catch (error: IOException) {
          JSONObject().put("error", problemOf(error)).toString()
        }
      }
    }
  }

  private fun roomOf(kind: String) = Drive.Room.entries.first { it.key == kind }

  /** What went wrong, in the words JavaScript knows: "expired", "limited", "failed" or "offline". */
  private fun problemOf(error: IOException): String = when {
    error is ExpiredException -> "expired"
    error is DriveStatusException -> if (error.status == 429 || error.status == 403) "limited" else "failed"
    else -> "offline"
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
      .put("expired", drive.isApiExpired)
      .toString()
  }
}
