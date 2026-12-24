package expo.modules.grabberxdownloads

import android.content.Context
import expo.modules.grabberxservices.ServicePrefs
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import org.json.JSONObject

/** What the PC answered. */
class PcAnswer(val status: Int, val body: JSONObject) {
  val ok: Boolean get() = status == 200 && body.optBoolean("ok")
  val error: String get() = body.optString("error").ifEmpty { "The PC answered $status." }
}

/** Talks to grabberX on the PC, with the session this phone was paired with. Every call throws IOException out of reach. */
class PcLink private constructor(private val baseUrl: String, private val token: String) {
  fun get(path: String, read: Int = READ_MS): PcAnswer = call(path, read) { }

  fun post(path: String, body: JSONObject): PcAnswer = call(path, READ_MS) {
    val bytes = body.toString().toByteArray()
    it.requestMethod = "POST"
    it.doOutput = true
    it.setRequestProperty("Content-Type", "application/json")
    it.setFixedLengthStreamingMode(bytes.size)
    it.outputStream.use { out -> out.write(bytes) }
  }

  /** Sends `length` bytes of a file from where `input` is. */
  fun postBytes(path: String, input: InputStream, length: Int): PcAnswer = call(path, SLOW_MS) {
    it.requestMethod = "POST"
    it.doOutput = true
    it.setRequestProperty("Content-Type", "application/octet-stream")
    it.setFixedLengthStreamingMode(length)
    it.outputStream.use { out ->
      val buffer = ByteArray(64 * 1024)
      var left = length
      while (left > 0) {
        val count = input.read(buffer, 0, minOf(buffer.size, left))
        if (count < 0) throw IOException("The file is shorter than it was.")
        out.write(buffer, 0, count)
        left -= count
      }
    }
  }

  /** A text answer line by line, or null when the PC has nothing there. */
  fun lines(path: String, use: (Sequence<String>) -> Unit): Boolean {
    val connection = open(path, SLOW_MS)
    try {
      if (connection.responseCode != 200) return false
      // Android asks for gzip and unpacks it by itself.
      connection.inputStream.bufferedReader().useLines(use)
      return true
    } finally {
      connection.disconnect()
    }
  }

  private fun open(path: String, read: Int) = (URL("$baseUrl$path").openConnection() as HttpURLConnection).apply {
    connectTimeout = CONNECT_MS
    readTimeout = read
    instanceFollowRedirects = false
    setRequestProperty("Cookie", "gather_m=$token")
    // PHONE_KNOWS in mobile-actions.ts: without it the PC answers as it did to phones from before TikTok and stories.
    setRequestProperty("X-Grabberx-Knows", "tiktok,stories")
  }

  private fun call(path: String, read: Int, send: (HttpURLConnection) -> Unit): PcAnswer {
    val connection = open(path, read)
    try {
      send(connection)
      val status = connection.responseCode
      val stream = if (status < 400) connection.inputStream else connection.errorStream
      val text = stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: ""
      return PcAnswer(status, runCatching { JSONObject(text) }.getOrElse { JSONObject() })
    } finally {
      connection.disconnect()
    }
  }

  companion object {
    private const val CONNECT_MS = 4_000
    private const val READ_MS = 20_000
    private const val SLOW_MS = 120_000

    /** Null when the phone isn't paired. */
    fun of(context: Context): PcLink? = ServicePrefs(context).session()?.let { PcLink(it.baseUrl, it.token) }

    fun query(vararg values: Pair<String, Any?>): String = values.filter { it.second != null }
      .joinToString("&", "?") { (name, value) -> "$name=${URLEncoder.encode(value.toString(), "UTF-8")}" }
  }
}
