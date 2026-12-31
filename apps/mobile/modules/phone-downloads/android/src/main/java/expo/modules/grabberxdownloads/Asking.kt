package expo.modules.grabberxdownloads

import android.content.Context
import java.io.IOException
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONObject

// What a download and a check for updates have in common when they ask a site.

private val ERROR_LINE = Regex("^\\[[^\\]]+]\\[error]")
/** One try at a file. gallery-dl then takes its other address, and says "Failed to download" when none worked (`isFailedTry` in parse-line.ts). */
private val FAILED_TRY = Regex("^\\[downloader\\.[^\\]]+]\\[error]")
private const val UNSUPPORTED_LINE = "[gallery-dl][error] Unsupported URL "
private const val TAKEN = "is another account now: this album is of number"
private val NOT_FOUND = Regex("\\bnot ?found|could not be found|does not exist|no longer exists", RegexOption.IGNORE_CASE)

/** Not for a site gallery-dl doesn't know: the page is read next, and says so itself if it has nothing. */
internal fun isErrorLine(text: String): Boolean = ERROR_LINE.containsMatchIn(text) && !text.startsWith(UNSUPPORTED_LINE)
internal fun isFailedTry(text: String): Boolean = FAILED_TRY.containsMatchIn(text)

/** Whether the account may have a new username, and can be found by its number (`canAskById` in account-id.ts). `username`: as its addresses have it. */
internal fun canAskById(spec: JSONObject, username: String, errors: Collection<String>): Boolean {
  val id = spec.optString("accountId")
  if (id.isEmpty() || id == username || spec.has("postId") || spec.optString("site") !in setOf("x", "instagram", "bluesky")) return false
  return errors.any { it.contains(TAKEN) || NOT_FOUND.containsMatchIn(it) }
}

/** The step with the account's number in its address in place of the username (`stepById` in account-id.ts). */
internal fun stepById(argv: List<String>, spec: JSONObject, username: String): List<String> {
  val id = spec.getString("accountId")
  val own = if (spec.optString("site") == "bluesky") id else "id:$id"
  val parts = argv.last().split('/').toMutableList()
  // A username can be a word of the address too, as "stories" is.
  val at = if (parts.getOrNull(3) == username) 3 else parts.lastIndexOf(username)
  if (at >= 0) parts[at] = own
  return argv.dropLast(1) + parts.joinToString("/")
}

/**
 * Keeps a site for the phone while the PC can be reached: both use one sign-in, and the site counts their requests
 * together. Returns why the phone has to wait, or null to go on. A PC out of reach isn't asking anything.
 */
internal fun leaseSite(context: Context, site: String, state: String, requests: AtomicInteger, limitedUntil: Long): String? {
  val count = requests.getAndSet(0)
  val limited = (limitedUntil - System.currentTimeMillis()) / 1000
  val body = JSONObject().put("site", site).put("state", state).put("requests", count)
  if (limited > 0) body.put("limitedFor", limited.coerceAtMost(86_400))
  return try {
    val answer = PcLink.of(context)?.post("/m/api/phone/lease", body) ?: return null
    if (answer.ok && !answer.body.optBoolean("go", true)) answer.body.optString("reason").ifEmpty { "The PC is downloading." } else null
  } catch (error: IOException) {
    requests.addAndGet(count)
    null
  }
}
