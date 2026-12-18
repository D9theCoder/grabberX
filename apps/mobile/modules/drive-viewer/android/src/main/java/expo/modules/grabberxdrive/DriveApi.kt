package expo.modules.grabberxdrive

import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder
import org.json.JSONObject

/** Google refused the sign-in. Only signing in again on the PC helps. */
class ExpiredException : IOException("Google sign-in expired.")

class DriveStatusException(val status: Int) : IOException("Google Drive answered $status.")

/**
 * Reads from Google Drive. It can only read: the one request to Drive here is a GET, and the one POST goes to Google's
 * sign-in server for an access token. Keep it so, as the sign-in itself would allow more (ADR-37).
 */
class DriveApi(
  private val grant: () -> Grant?,
  private val apiBase: String = "https://www.googleapis.com",
  private val tokenUrl: String = "https://oauth2.googleapis.com/token",
  private val now: () -> Long = System::currentTimeMillis,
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
      "fields" to "nextPageToken,files(id,name,mimeType,size,modifiedTime,parents,appProperties,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis))",
      pageToken?.let { "pageToken" to it },
    )
    return JSONObject(String(get("$apiBase/drive/v3/files?${encode(query)}"), Charsets.UTF_8))
  }

  /** Exactly the bytes `range` of a file as it is on Drive. */
  fun bytes(fileId: String, range: LongRange): ByteArray {
    if (range.isEmpty()) return ByteArray(0)
    val wanted = (range.last - range.first + 1).toInt()
    val got = get("$apiBase/drive/v3/files/${encode(fileId)}?alt=media", range)
    if (got.size != wanted) throw IOException("Google Drive sent ${got.size} of $wanted bytes.")
    return got
  }

  /** Google's own preview of a file that isn't encrypted; null when it has none. Its address lasts only hours, so it is asked for each time. */
  fun preview(fileId: String): ByteArray? {
    val answer = JSONObject(String(get("$apiBase/drive/v3/files/${encode(fileId)}?fields=thumbnailLink"), Charsets.UTF_8))
    val link = answer.optString("thumbnailLink").ifEmpty { return null }
    // The sign-in goes only to Google.
    val address = URL(link)
    if (address.protocol != "https" || !address.host.endsWith(".googleusercontent.com")) return null
    return get(link.replace(Regex("=s\\d+$"), "=s480"))
  }

  private fun get(url: String, range: LongRange? = null): ByteArray {
    for (attempt in 0..1) {
      val connection = open(url)
      try {
        connection.setRequestProperty("Authorization", "Bearer ${accessToken(attempt > 0)}")
        // Asked as it is stored: a compressed answer has no byte ranges.
        connection.setRequestProperty("Accept-Encoding", "identity")
        if (range != null) connection.setRequestProperty("Range", "bytes=${range.first}-${range.last}")
        when (val status = connection.responseCode) {
          206 -> return connection.inputStream.use { it.readBytes() }
          200 -> return connection.inputStream.use { if (range == null) it.readBytes() else throw IOException("Google Drive ignored the range.") }
          401 -> if (attempt > 0) throw ExpiredException()
          else -> throw DriveStatusException(status)
        }
      } finally {
        connection.disconnect()
      }
    }
    throw ExpiredException()
  }

  @Synchronized
  private fun accessToken(renew: Boolean): String {
    val grant = grant() ?: throw IOException("This phone may not read Google Drive.")
    token?.let { if (!renew && it.grantId == grant.id && now() + SKEW_MS < it.expiresAt) return it.value }
    val fields = listOfNotNull(
      "client_id" to grant.clientId,
      grant.clientSecret?.let { "client_secret" to it },
      "refresh_token" to grant.refreshToken,
      "grant_type" to "refresh_token",
    )
    val connection = open(tokenUrl)
    try {
      val body = encode(fields).toByteArray()
      connection.requestMethod = "POST"
      connection.doOutput = true
      connection.setRequestProperty("Content-Type", "application/x-www-form-urlencoded")
      connection.setFixedLengthStreamingMode(body.size)
      connection.outputStream.use { it.write(body) }
      val status = connection.responseCode
      if (status == 400 || status == 401) {
        expiredGrant = grant.id
        throw ExpiredException()
      }
      if (status != 200) throw DriveStatusException(status)
      val answer = JSONObject(connection.inputStream.use { String(it.readBytes(), Charsets.UTF_8) })
      val value = answer.optString("access_token").ifEmpty { throw IOException("Google sent no access token.") }
      token = Token(grant.id, value, now() + answer.optLong("expires_in", 3600) * 1000)
      expiredGrant = null
      return value
    } finally {
      connection.disconnect()
    }
  }

  @Synchronized
  fun forget() {
    token = null
    expiredGrant = null
  }

  private fun open(url: String) = (URL(url).openConnection() as HttpURLConnection).apply {
    connectTimeout = 10_000
    readTimeout = 20_000
    useCaches = false
    // Google answers these itself, so a redirect is refused rather than followed with the sign-in attached.
    instanceFollowRedirects = false
  }

  private fun encode(text: String) = URLEncoder.encode(text, "UTF-8")
  private fun encode(fields: List<Pair<String, String>>) = fields.joinToString("&") { (name, value) -> "$name=${encode(value)}" }

  companion object {
    private const val SKEW_MS = 60_000L
  }
}
