package expo.modules.grabberxsystem

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.util.Collections
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Dispatcher
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response

/**
 * Downloads files from the PC, as many side by side as the app asks for. expo-file-system's downloader can't: OkHttp
 * asks one server for five things at a time unless it is told otherwise, and Expo gives no way to tell it.
 *
 * A file that is there in part goes on from its last byte, which is how an interrupted one continues.
 */
class Transfers(atOnce: Int = AT_ONCE) {
  private val client = OkHttpClient.Builder()
    .dispatcher(Dispatcher().apply {
      maxRequests = atOnce
      maxRequestsPerHost = atOnce
    })
    .connectTimeout(15, TimeUnit.SECONDS)
    .readTimeout(60, TimeUnit.SECONDS)
    .writeTimeout(60, TimeUnit.SECONDS)
    .pingInterval(10, TimeUnit.SECONDS)
    .build()

  private val calls = ConcurrentHashMap<String, Call>()

  /** Cancelled before they began: the app's start and its cancel can reach this in either order. */
  private val early: MutableSet<String> = Collections.newSetFromMap(ConcurrentHashMap())

  /** `done` hears once, on a thread of its own: the size of the whole file, or why it isn't here. */
  fun start(id: String, url: String, file: File, headers: Map<String, String>, done: (Result<Long>) -> Unit) {
    val from = file.length()
    val request = try {
      Request.Builder().url(url).apply {
        headers.forEach { (name, value) -> header(name, value) }
        // The bytes as they are on the PC, so a part of them can be continued.
        header("Accept-Encoding", "identity")
        if (from > 0) header("Range", "bytes=$from-")
      }.build()
    } catch (error: IllegalArgumentException) {
      return done(Result.failure(IOException("Not an address: ${error.message}")))
    }
    val call = client.newCall(request)
    calls[id] = call
    if (early.remove(id)) call.cancel()
    call.enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) = end(Result.failure(e))

      override fun onResponse(call: Call, response: Response) = end(runCatching { response.use { take(it, file, from) } })

      private fun end(result: Result<Long>) {
        calls.remove(id)
        done(result)
      }
    })
  }

  fun cancel(id: String) {
    val call = calls[id]
    if (call != null) return call.cancel()
    early.add(id)
    // Started between the two lines above.
    calls[id]?.let { if (early.remove(id)) it.cancel() }
  }

  /** For one that ended while its cancel was on the way, so that isn't kept for ever. */
  fun forget(id: String) {
    early.remove(id)
  }

  private fun take(response: Response, file: File, from: Long): Long {
    val range = response.header("Content-Range")
    if (response.code == RANGE_NOT_SATISFIABLE && from > 0) {
      // Nothing after what is here: it was whole already. Any other size means it isn't the same file any more.
      if (range?.substringAfterLast('/')?.toLongOrNull() == from) return from
      file.delete()
      throw IOException("The part that was here isn't of this file.")
    }
    if (!response.isSuccessful) throw IOException("HTTP ${response.code}")
    val goesOn = response.code == PARTIAL && from > 0
    if (goesOn && range != null && !range.startsWith("bytes $from-")) throw IOException("The PC sent another part of the file.")
    val body = response.body ?: throw IOException("Nothing was sent.")
    file.parentFile?.mkdirs()
    FileOutputStream(file, goesOn).use { output -> body.byteStream().copyTo(output, BUFFER) }
    return file.length()
  }

  companion object {
    /** The app's own limit is 128 (`at-once.ts`); the rest is for what is asked for beside those. */
    const val AT_ONCE = 160
    private const val BUFFER = 64 * 1024
    private const val PARTIAL = 206
    private const val RANGE_NOT_SATISFIABLE = 416
  }
}
