package expo.modules.grabberxdrive

import java.io.IOException
import java.net.URL
import java.net.URLEncoder
import java.util.concurrent.TimeUnit
import kotlin.random.Random
import okhttp3.ConnectionPool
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
 * fetched ahead leaves some places free, so the file the person opens or a tile on screen never queues behind it.
 *
 * Google says "slow down" when too much is asked at once, so `slowDown` halves the places, and they come back one by one
 * as requests go well again.
 */
class Lanes(private val most: Int) {
  private val lock = Object()
  private var busy = 0
  private var limit = most
  private val least = minOf(most, 4)
  /** Requests that went well since the last change of `limit`. */
  private var well = 0

  /** Places there are now. */
  val places: Int get() = synchronized(lock) { limit }

  fun slowDown() = synchronized(lock) {
    // Several requests under way are refused together: that is one sign and not many.
    if (well == 0 && limit < most) return
    limit = maxOf(least, limit / 2)
    well = 0
  }

  private fun wentWell() {
    well += 1
    if (limit < most && well >= limit) {
      limit += 1
      // Not back to 0, which says that nothing has gone well since Google last refused.
      well = 1
    }
  }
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
    var done = false
    try {
      return work().also { done = true }
    } finally {
      synchronized(lock) {
        busy -= 1
        if (done) wentWell()
        lock.notifyAll()
      }
    }
  }

  private fun free(priority: Priority): Boolean {
    val room = if (priority == Priority.AHEAD) maxOf(1, limit - if (limit >= 12) 4 else 2) else limit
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

  @Volatile
  private var token: Token? = null

  private class Link(val address: String, val at: Long)

  /** Where Google's own previews are, as the last listing said, which spares asking for each before fetching it. */
  private val links = object : LinkedHashMap<String, Link>() {
    override fun removeEldestEntry(eldest: Map.Entry<String, Link>) = size > LINKS
  }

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
    val page = json("$apiBase/drive/v3/files?${encode(query)}")
    page.optJSONArray("files")?.let { files -> for (index in 0 until files.length()) takeLink(files.getJSONObject(index)) }
    return page
  }

  /** Keeps a listed file's preview address here, as no one else needs it and it lasts only hours. */
  private fun takeLink(file: JSONObject) {
    val link = file.remove("thumbnailLink") as? String ?: return
    synchronized(links) { links[file.optString("id")] = Link(link, now()) }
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
    val page = json("$apiBase/drive/v3/changes?${encode(query)}")
    page.optJSONArray("changes")?.let { changes -> for (index in 0 until changes.length()) changes.getJSONObject(index).optJSONObject("file")?.let(::takeLink) }
    return page
  }

  /** Exactly the bytes `range` of a file as it is on Drive. */
  fun bytes(fileId: String, range: LongRange, priority: Priority = Priority.OPEN): ByteArray {
    if (range.isEmpty()) return ByteArray(0)
    val wanted = range.last - range.first + 1
    val got = get("$apiBase/drive/v3/files/${encode(fileId)}?alt=media", priority, range)
    if (got.size.toLong() != wanted) throw IOException("Google Drive sent ${got.size} of $wanted bytes.")
    return got
  }

  /**
   * Google's own preview of a file that isn't encrypted; null when it has none. Its address lasts only hours, so one from
   * a listing is used while it is fresh and asked for otherwise.
   */
  fun preview(fileId: String, priority: Priority = Priority.SHOW): ByteArray? {
    val listed = synchronized(links) { links[fileId] }
    if (listed != null && now() - listed.at < LINK_MS) {
      try {
        previewAt(listed.address, priority)?.let { return it }
      } catch (_: DriveStatusException) {
        // It stopped working sooner than expected.
      }
      synchronized(links) { links.remove(fileId) }
    }
    val answer = json("$apiBase/drive/v3/files/${encode(fileId)}?fields=thumbnailLink", priority)
    return previewAt(answer.optString("thumbnailLink").ifEmpty { return null }, priority)
  }

  private fun previewAt(link: String, priority: Priority): ByteArray? {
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
    var refused: String? = null
    var tries = 0
    while (true) {
      tries += 1
      var used: String? = null
      val waitMs: Long = try {
        return lanes.run(priority) {
          val access = accessToken(refused)
          used = access
          val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $access")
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
          if (refused != null) throw ExpiredException()
          refused = used
          tries -= 1
          continue
        }
        if (error.status == 429) lanes.slowDown()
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

  /** The token for Google, without waiting for anyone while the one held is good. `refused` is one Google just turned down. */
  private fun accessToken(refused: String?): String {
    val grant = grant() ?: throw IOException("This phone may not read Google Drive.")
    return held(grant, refused) ?: renewed(grant, refused)
  }

  private fun held(grant: Grant, refused: String?): String? =
    token?.takeIf { it.grantId == grant.id && it.value != refused && now() + SKEW_MS < it.expiresAt }?.value

  /** One at a time: those that waited take the token the first one got. */
  @Synchronized
  private fun renewed(grant: Grant, refused: String?): String {
    held(grant, refused)?.let { return it }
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
    synchronized(links) { links.clear() }
  }

  private fun encode(text: String) = URLEncoder.encode(text, "UTF-8")
  private fun encode(fields: List<Pair<String, String>>) = fields.joinToString("&") { (name, value) -> "$name=${encode(value)}" }

  companion object {
    private const val SKEW_MS = 60_000L
    /** Google compresses an answer only for a user agent that names gzip. */
    const val USER_AGENT = "grabberX-phone (gzip)"
    const val ITEM_FIELDS =
      "id,name,mimeType,size,modifiedTime,parents,appProperties,thumbnailLink,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis)"
    /** Answers that say to wait, or that something went wrong on Google's side: worth asking again. */
    private val AGAIN = setOf(429, 500, 502, 503, 504)
    private const val TRIES = 3
    private const val BACKOFF_MS = 400L
    private const val MAX_WAIT_MS = 8_000L
    /** Google's error answers are small; the reason is near the start. */
    private const val RATE_BODY_BYTES = 8L * 1024
    /**
     * Requests at once. Over HTTP/2 they share one connection to Google. When that earns Google's "slow down" answers
     * (429, or 403 with a rate-limit reason), `Lanes` closes some of them for a while.
     */
    private const val LANES = 20
    /** Google's preview addresses work for some hours; this is well inside that. */
    private const val LINK_MS = 60L * 60 * 1000
    private const val LINKS = 20_000

    /** One for the app, so every request reuses the same connections. */
    private val shared: OkHttpClient by lazy {
      OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        // Where Google answers over HTTP/1.1 each lane needs a connection, and the default keeps only five.
        .connectionPool(ConnectionPool(16, 5, TimeUnit.MINUTES))
        // Google answers these itself, so a redirect is refused rather than followed with the sign-in attached.
        .followRedirects(false)
        .followSslRedirects(false)
        .build()
    }
  }
}
