package expo.modules.grabberxdownloads

import java.io.File
import org.json.JSONArray
import org.json.JSONObject

/**
 * Asks one account what an update would download. gallery-dl reads the list as in the update itself, but with
 * `--no-download` and on a copy of the archive, since it notes each file down there as if it had been saved.
 */
internal class AccountCheck(
  private val item: JSONObject,
  private val scratch: File,
  /** Runs gallery-dl and returns its exit code. */
  private val run: (List<String>, LineSink) -> Int,
  /** Has the run that is going ended, from another thread. */
  private val halt: () -> Unit,
  private val pageStep: (List<String>) -> List<String>,
) : LineSink {
  /** Why it ended before gallery-dl did. After PUT_OFF the account is asked again another time. */
  enum class Cut { FULL, LIMITED, TIME, PUT_OFF }

  @Volatile var cut: Cut? = null
    private set
  /** For how long the site wants no requests. */
  @Volatile var limitedForMs = 0L
    private set
  /** Requests since this was last read. */
  val requests = java.util.concurrent.atomic.AtomicInteger()

  private var found = 0
  private val errors = LinkedHashSet<String>()

  @Synchronized
  fun end(why: Cut) {
    if (cut != null) return
    cut = why
    halt()
  }

  /** What it found, for `outcomeOf` in phone-check.ts; null when it was put off. */
  fun ask(): JSONObject? {
    val spec = item.getJSONObject("spec")
    val stories = item.getJSONArray("stories")
    val hasPosts = (0 until stories.length()).any { !stories.getBoolean(it) }
    var steps = item.getJSONArray("steps").let { all -> (0 until all.length()).map { at -> all.getJSONArray(at).let { argv -> List(argv.length(), argv::getString) } } }
      .map { checkArgv(it, File(scratch, ARCHIVE), File(scratch, "files")) }
    var failed = false
    var readsPage = false
    var isById = false
    var index = 0
    while (index < steps.size && cut == null) {
      errors.clear()
      val code = run(steps[index], this)
      if (cut != null) break
      if (code == Engine.UNSUPPORTED && !readsPage) {
        readsPage = true
        steps = steps.map(pageStep)
        continue
      }
      failed = code != 0 && code != Engine.FILES
      if (failed && !isById && found == 0 && canAskById(spec, spec.optString("account"), errors)) {
        isById = true
        steps = steps.map { stepById(it, spec, spec.optString("account")) }
        failed = false
        continue
      }
      if (stories.getBoolean(index)) {
        // As in a download: stories that can't be read keep nothing from the posts. TikTok's end as if all was well.
        failed = !hasPosts && (failed || errors.isNotEmpty())
      }
      if (failed) break
      index += 1
    }
    if (cut == Cut.PUT_OFF) return null
    return JSONObject()
      .put("found", found)
      .put("full", cut == Cut.FULL)
      .put("limited", cut == Cut.LIMITED)
      .put("timedOut", cut == Cut.TIME)
      .put("failed", failed)
      .put("errors", JSONArray(if (failed) errors.toList() else emptyList<String>()))
  }

  override fun onLine(kind: String, text: String) {
    when (kind) {
      // Its "walk" and "entry" say how far a download got and what it saved. This is none.
      "event" -> {
        val event = JSONObject(text)
        when (event.optString("t")) {
          "request" -> requests.incrementAndGet()
          "wait" -> {
            limitedForMs = event.optLong("seconds") * 1000
            end(Cut.LIMITED)
          }
        }
      }
      "stdout" -> if (text.isNotBlank() && !text.startsWith("# ") && cut == null) {
        found += 1
        if (found >= CAP) end(Cut.FULL)
      }
      "stderr" -> if (isErrorLine(text) && errors.size < ERRORS_KEPT) errors.add(text.take(400))
    }
  }

  companion object {
    /** As `NEW_FILES_CAP` in update-check.ts. */
    const val CAP = 100
    const val ARCHIVE = "archive.sqlite3"
    private const val ERRORS_KEPT = 6

    /** An update's arguments made harmless. Refuses any that would write to the account's own archive or folder. */
    fun checkArgv(argv: List<String>, archive: File, files: File): List<String> {
      val own = argv.toMutableList()
      for ((option, place) in listOf("--download-archive" to archive, "-d" to files)) {
        val at = own.indexOf(option)
        require(at >= 0 && at + 1 < own.size - 1) { "A check needs its own $option." }
        own[at + 1] = place.path
      }
      own.add(own.size - 1, "--no-download")
      return own
    }
  }
}
