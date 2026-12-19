package expo.modules.grabberxdrive

import java.io.IOException
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject

/** Google refused the sign-in. Only signing in again on the PC helps. */
class ExpiredException : IOException("Google sign-in expired.")

/** `waitMs` is Google's own word on how long to wait before asking again, when it gave one. */
class DriveStatusException(val status: Int, val waitMs: Long? = null) : IOException("Google Drive answered $status.")

/** Who is waiting for a request: the file the person opened, a picture on screen, or something fetched ahead. */
enum class Priority { OPEN, SHOW, AHEAD }

/**
 * How many requests run at once, and who goes first. A request waits while one more urgent than it waits, and what is
 * fetched ahead leaves two places free, so the file the person opens or a tile on screen never queues behind it.
 */
class Lanes(private val most: Int) {
  private val lock = Object()
  private var busy = 0
  private val waiting = IntArray(Priority.entries.size)

  fun <T> run(priority: Priority, work: () -> T): T {
    synchronized(lock) {
      waiting[priority.ordinal] += 1
      try {
        while (!free(priority)) lock.wait()
      } finally {
        waiting[priority.ordinal] -= 1
      }
      busy += 1
    }
    try {
      return work()
    } finally {
      synchronized(lock) {
        busy -= 1
        lock.notifyAll()
      }
    }
  }

  private fun free(priority: Priority): Boolean {
    val room = if (priority == Priority.AHEAD) maxOf(1, most - 2) else most
    return busy < room && (0 until priority.ordinal).none { waiting[it] > 0 }
  }
}

/**
 * Reads from Google Drive. It can only read: the one request to Drive here is a GET, and the one POST goes to Google's
 * sign-in server for an access token. Keep it so, as the sign-in itself would allow more (ADR-37).
 *
 * All requests share one client, so they share connections, over HTTP/2 where Google offers it. Lists come compressed;
 * file bytes don't, as a compressed answer has no byte ranges. An answer that says to wait, or one lost on the way, is
 * asked for again a couple of times before it counts as failed.
 */
class DriveApi(
  private val grant: () -> Grant?,
  private val apiBase: String = "https://www.googleapis.com",
  private val tokenUrl: String = "https://oauth2.googleapis.com/token",
  private val now: () -> Long = System::currentTimeMillis,
  private val client: OkHttpClient = shared,
  private val pause: (Long) -> Unit = Thread::sleep,
  private val lanes: Lanes = Lanes(LANES),
) {
  private class Token(val grantId: String, val value: String, val expiresAt: Long)

  private var token: Token? = null

  @Volatile
  private var expiredGrant: String? = null

  val expired: Boolean get() = expiredGrant != null && expiredGrant == grant()?.id

  /** One page of everything grabberX put on this Drive, folders included, as Google wrote it. */
  fun list(pageToken: String?): JSONObject {
    val query = listOfNotNull(
      "q" to "trashed = false",
      "spaces" to "drive",
      "pageSize" to "1000",
      "fields" to "nextPageToken,files($ITEM_FIELDS)",
      pageToken?.let { "pageToken" to it },
    )
    return json("$apiBase/drive/v3/files?${encode(query)}")
  }

  /** Where the list of changes starts now: what changes after this moment is read from it. */
  fun startPageToken(): String =
    json("$apiBase/drive/v3/changes/startPageToken?fields=startPageToken").optString("startPageToken").ifEmpty {
      throw IOException("Google sent no start of its changes.")
    }

  /**
   * One page of what changed since `pageToken`: each change names a file, and carries it as `list` would unless it was
   * removed or can't be seen any more. The last page has `newStartPageToken`, where the next look starts.
   */
  fun changes(pageToken: String): JSONObject {
    val query = listOf(
      "pageToken" to pageToken,
      "pageSize" to "1000",
      "spaces" to "drive",
      "includeRemoved" to "true",
      "fields" to "nextPageToken,newStartPageToken,changes(fileId,removed,file($ITEM_FIELDS,trashed))",
    )
    return json("$apiBase/drive/v3/changes?${encode(query)}")
  }

  /** Exactly the bytes `range` of a file as it is on Drive. */
  fun bytes(fileId: String, range: LongRange, priority: Priority = Priority.OPEN): ByteArray {
    if (range.isEmpty()) return ByteArray(0)
    val wanted = range.last - range.first + 1
    val got = get("$apiBase/drive/v3/files/${encode(fileId)}?alt=media", priority, range)
    if (got.size.toLong() != wanted) throw IOException("Google Drive sent ${got.size} of $wanted bytes.")
    return got
  }

  /** Google's own preview of a file that isn't encrypted; null when it has none. Its address lasts only hours, so it is asked for each time. */
  fun preview(fileId: String, priority: Priority = Priority.SHOW): ByteArray? {
    val answer = json("$apiBase/drive/v3/files/${encode(fileId)}?fields=thumbnailLink", priority)
    val link = answer.optString("thumbnailLink").ifEmpty { return null }
    // The sign-in goes only to Google.
    val address = URL(link)
    if (address.protocol != "https" || !address.host.endsWith(".googleusercontent.com")) return null
    return get(link.replace(Regex("=s\\d+$"), "=s480"), priority)
  }

  /** Google leaves out the spaces that make JSON readable only when asked to. */
  private fun json(url: String, priority: Priority = Priority.SHOW): JSONObject {
    val compact = url + (if ('?' in url) "&" else "?") + "prettyPrint=false"
    return JSONObject(String(get(compact, priority), Charsets.UTF_8))
  }

  private fun get(url: String, priority: Priority, range: LongRange? = null): ByteArray {
    var renewed = false
    var tries = 0
    while (true) {
      tries += 1
      val waitMs: Long = try {
        return lanes.run(priority) {
          val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer ${accessToken(renewed)}")
            .header("User-Agent", USER_AGENT)
            .apply {
              // Asked as it is stored: a compressed answer has no byte ranges. Without the header the client asks for
              // gzip and undoes it itself.
              if (range != null) header("Accept-Encoding", "identity").header("Range", "bytes=${range.first}-${range.last}")
            }
            .build()
          client.newCall(request).execute().use { response -> body(response, range) }
        }
      } catch (error: ExpiredException) {
        throw error
      } catch (error: DriveStatusException) {
        if (error.status == 401) {
          if (renewed) throw ExpiredException()
          renewed = true
          tries -= 1
          continue
        }
        if (error.status !in AGAIN || tries >= TRIES) throw error
        error.waitMs?.coerceAtMost(MAX_WAIT_MS) ?: backoff(tries)
      } catch (error: IOException) {
        // Without access any more, asking again would only ask Google for nothing.
        if (grant() == null || tries >= TRIES) throw error
        backoff(tries)
      }
      pause(waitMs)
    }
  }

  private fun body(response: Response, range: LongRange?): ByteArray {
    val status = response.code
    if (status == 206 || (status == 200 && range == null)) return response.body!!.bytes()
    if (status == 200) throw IOException("Google Drive ignored the range.")
    val seconds = response.header("Retry-After")?.trim()?.toLongOrNull()
    // Google also says "slow down" as a 403 whose reason names a rate limit. That one is worth waiting for, like a 429;
    // any other 403 (no access) isn't.
    if (status == 403 && rateLimited(response)) throw DriveStatusException(429, seconds?.let { it * 1000 })
    throw DriveStatusException(status, seconds?.let { it * 1000 })
  }

  private fun rateLimited(response: Response): Boolean =
    runCatching { response.peekBody(RATE_BODY_BYTES).string() }.getOrDefault("").contains("ratelimitexceeded", ignoreCase = true)

  private fun backoff(tries: Int): Long = (BACKOFF_MS shl (tries - 1)) + Random.nextLong(BACKOFF_MS)

  @Synchronized
  private fun accessToken(renew: Boolean): String {
    val grant = grant() ?: throw IOException("This phone may not read Google Drive.")
    token?.let { if (!renew && it.grantId == grant.id && now() + SKEW_MS < it.expiresAt) return it.value }
    val form = FormBody.Builder()
      .add("client_id", grant.clientId)
      .apply { grant.clientSecret?.let { add("client_secret", it) } }
      .add("refresh_token", grant.refreshToken)
      .add("grant_type", "refresh_token")
      .build()
    val request = Request.Builder().url(tokenUrl).header("User-Agent", USER_AGENT).post(form).build()
    client.newCall(request).execute().use { response ->
      val status = response.code
      if (status == 400 || status == 401) {
        expiredGrant = grant.id
        throw ExpiredException()
      }
      if (status != 200) throw DriveStatusException(status)
      val answer = JSONObject(response.body!!.string())
      val value = answer.optString("access_token").ifEmpty { throw IOException("Google sent no access token.") }
      token = Token(grant.id, value, now() + answer.optLong("expires_in", 3600) * 1000)
      expiredGrant = null
      return value
    }
  }

  @Synchronized
  fun forget() {
    token = null
    expiredGrant = null
  }

  private fun encode(text: String) = URLEncoder.encode(text, "UTF-8")
  private fun encode(fields: List<Pair<String, String>>) = fields.joinToString("&") { (name, value) -> "$name=${encode(value)}" }

  companion object {
    private const val SKEW_MS = 60_000L
    /** Google compresses an answer only for a user agent that names gzip. */
    const val USER_AGENT = "grabberX-phone (gzip)"
    const val ITEM_FIELDS =
      "id,name,mimeType,size,modifiedTime,parents,appProperties,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)"
    /** Answers that say to wait, or that something went wrong on Google's side: worth asking again. */
    private val AGAIN = setOf(429, 500, 502, 503, 504)
    private const val TRIES = 3
    private const val BACKOFF_MS = 400L
    private const val MAX_WAIT_MS = 8_000L
    /** Google's error answers are small; the reason is near the start. */
    private const val RATE_BODY_BYTES = 8L * 1024
    /**
     * Requests at once. Over HTTP/2 they share one connection to Google. More than this mostly earns Google's "slow down"
     * answers (429, or 403 with a rate-limit reason), which cost a backoff each and make everything slower.
     */
    private const val LANES = 10

    /** One for the app, so every request reuses the same connections. */
    private val shared: OkHttpClient by lazy {
      OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        // Google answers these itself, so a redirect is refused rather than followed with the sign-in attached.
        .followRedirects(false)
        .followSslRedirects(false)
        .build()
    }
  }
}
