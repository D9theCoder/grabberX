package expo.modules.grabberxdownloads

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * A Check for updates on the phone: the accounts still to ask, what was found, and which sites asked for a pause. Kept in a
 * file, so a check goes on after Android ended the app. An account leaves the line only once its answer is in.
 */
internal class CheckBook(private val file: File) {
  private var book: JSONObject? = try {
    if (file.exists()) JSONObject(file.readText()) else null
  } catch (error: Exception) {
    null
  }

  /** The account that is being asked now. */
  private var current: String? = null
  /** Until when nothing can be asked, as every site left is on hold; 0 while something can. */
  private var waitingFor: Pair<String, Long>? = null
  /** What else keeps the check from going on. */
  var hold: String? = null
    @Synchronized set

  val isGoing: Boolean
    @Synchronized get() = book?.optString("status") == "checking"

  /**
   * `plan`: `items` to ask, `rows` that are known without asking, and how many of those rows count as `checked`. A row
   * for an account that is asked again stays until its new one comes.
   */
  @Synchronized
  fun begin(plan: JSONObject, now: Long) {
    val items = plan.getJSONArray("items")
    val checked = plan.optInt("checked")
    current = null
    waitingFor = null
    hold = null
    book = JSONObject()
      .put("status", "checking")
      .put("startedAt", now)
      .put("total", items.length() + checked)
      .put("checked", checked)
      .put("items", items)
      .put("rows", plan.getJSONArray("rows"))
      .put("holds", JSONObject())
      .put("limits", JSONObject())
    endWhenDone(now)
    save()
  }

  /** The next account a site can be asked about, or null when the check is over or everything has to wait. */
  @Synchronized
  fun next(now: Long): JSONObject? {
    val own = book?.takeIf { isGoing } ?: return null
    val holds = own.getJSONObject("holds")
    val items = own.getJSONArray("items").objects()
    val free = items.firstOrNull { holds.optLong(it.getString("site")) <= now }
    current = free?.getString("folder")
    waitingFor = if (free != null) null else items.map { it.getString("site") }.distinct().minByOrNull(holds::optLong)?.let { it to holds.optLong(it) }
    return free
  }

  /** Keeps the answer for an account. Nothing when the check was stopped or begun anew since it was asked. */
  @Synchronized
  fun note(item: JSONObject, facts: JSONObject, now: Long) {
    val own = book?.takeIf { isGoing } ?: return
    val items = own.getJSONArray("items").objects()
    if (items.none { it === item }) return
    val folder = item.getString("folder")
    own.put("items", JSONArray(items.filter { it !== item }))
    val row = JSONObject().put("folder", folder).put("stamp", item.optString("stamp")).put("facts", facts)
    own.put("rows", JSONArray(own.getJSONArray("rows").objects().filter { !it.isOf(folder) } + row))
    own.put("checked", own.getInt("checked") + 1)
    current = null
    endWhenDone(now)
    save()
  }

  /**
   * The site said no until `until`: it is left alone, and its accounts keep their places. After `LIMITS` times the rest
   * of its accounts aren't asked any more.
   */
  @Synchronized
  fun limited(site: String, until: Long, now: Long) {
    val own = book?.takeIf { isGoing } ?: return
    val limits = own.getJSONObject("limits")
    limits.put(site, limits.optInt(site) + 1)
    own.getJSONObject("holds").put(site, until.coerceIn(now, now + LONGEST_HOLD_MS))
    if (limits.getInt(site) >= LIMITS) {
      for (item in own.getJSONArray("items").objects().filter { it.getString("site") == site }) note(item, JSONObject().put("limited", true), now)
    }
    save()
  }

  @Synchronized
  fun stop(now: Long) {
    if (isGoing) end(true, now)
    save()
  }

  /** An update of the account began, so what was found for it says nothing any more. */
  @Synchronized
  fun drop(folder: String) {
    val own = book ?: return
    val rows = own.getJSONArray("rows").objects()
    val left = rows.filter { !it.isOf(folder) }
    if (left.size == rows.size) return
    own.put("rows", JSONArray(left))
    save()
  }

  /** What a check that is over found, as accounts with new posts and all the accounts it has an answer for. Once for each check. */
  @Synchronized
  fun takeFound(): Pair<List<String>, List<String>>? {
    val own = book?.takeIf { !isGoing && !it.optBoolean("told") } ?: return null
    own.put("told", true)
    save()
    val rows = own.getJSONArray("rows").objects().filter { it.has("facts") }
    val found = rows.filter { it.getJSONObject("facts").optInt("found") > 0 }
    return found.map { it.getString("folder") } to rows.map { it.getString("folder") }
  }

  /** Whether there is something left to ask. A check cut off too long ago is over: what it found would mix with older news. */
  @Synchronized
  fun hasWork(now: Long): Boolean {
    val own = book?.takeIf { isGoing } ?: return false
    if (now - own.getLong("startedAt") in 0..RESUME_WITHIN_MS) return true
    stop(now)
    return false
  }

  /** For the app: all but what is only for asking. */
  @Synchronized
  fun json(): JSONObject? {
    val own = book ?: return null
    val out = JSONObject()
    for (key in listOf("status", "startedAt", "at", "cancelled", "total", "checked", "rows")) if (own.has(key)) out.put(key, own.get(key))
    if (!isGoing) return out
    current?.let { out.put("current", it) }
    waitingFor?.let { (site, until) -> out.put("waiting", JSONObject().put("site", site).put("until", until)) }
    hold?.let { out.put("hold", it) }
    return out
  }

  private fun endWhenDone(now: Long) {
    if (book!!.getJSONArray("items").length() == 0) end(false, now)
  }

  private fun end(cancelled: Boolean, now: Long) {
    current = null
    waitingFor = null
    hold = null
    book!!.put("status", "done").put("cancelled", cancelled).put("at", now).put("items", JSONArray())
  }

  private fun save() {
    val own = book ?: return
    val fresh = File(file.path + ".new")
    fresh.writeText(own.toString())
    if (!fresh.renameTo(file)) {
      file.delete()
      fresh.renameTo(file)
    }
  }

  private fun JSONObject.isOf(folder: String) = getString("folder").equals(folder, true)

  companion object {
    const val LIMITS = 3
    const val LONGEST_HOLD_MS = 60 * 60 * 1000L
    const val RESUME_WITHIN_MS = 12 * 60 * 60 * 1000L
  }
}

internal fun JSONArray.objects(): List<JSONObject> = (0 until length()).map(::getJSONObject)
