package expo.modules.grabberxdownloads

import android.content.Context
import android.media.MediaScannerConnection
import android.net.ConnectivityManager
import android.util.Log
import java.io.BufferedWriter
import java.io.File
import java.io.IOException
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

/** Runs the phone's downloads, one at a time, on the thread that calls `run`. */
object Downloads {
  private const val BEAT_MS = 25_000L
  private const val MIN_FREE_BYTES = 500L * 1024 * 1024
  private const val ERRORS_KEPT = 6
  private val ERROR_LINE = Regex("^\\[[^\\]]+]\\[error]")
  /** One try at a file. gallery-dl then takes its other address, and says "Failed to download" when none worked (`isFailedTry` in parse-line.ts). */
  private val FAILED_TRY = Regex("^\\[downloader\\.[^\\]]+]\\[error]")
  /** Whose posts gallery-dl lists, and a username that someone else has by now (`identityStep` in account-id.ts). */
  private val ACCOUNT_LINE = Regex("^\\[grabberX]\\[info] Account (\\S+) is @(\\S+)$")
  private const val TAKEN = "is another account now: this album is of number"
  private val NOT_FOUND = Regex("\\bnot ?found|could not be found|does not exist|no longer exists", RegexOption.IGNORE_CASE)
  /** `MISSING_FILES` in phone-runs.ts knows it by its words. */
  const val MISSING_FILES = "[grabberX][error] Everything else is here, but some files couldn't be downloaded. Later updates try them again."
  private const val UNSUPPORTED_LINE = "[gallery-dl][error] Unsupported URL "

  /** Why a run ended before gallery-dl did. */
  private enum class Cut { USER, LATER, DISK }

  @Volatile private var currentId: String? = null
  @Volatile private var cut: Cut? = null
  private val waiter = Object()
  /** A run Android cut short may still be ending when the next service begins. */
  private val turn = Any()

  /** Why the run that is next doesn't start or go on yet, for the app to show. */
  @Volatile var hold: String? = null
    private set(value) {
      if (field == value) return
      field = value
      Changes.tell("jobs")
    }

  /** Stops a run the person doesn't want any more, whether it goes or waits. */
  fun stop(context: Context, id: String) {
    val store = Store.of(context)
    if (store.moveJob(id, "queued", "status" to "stopped", "endedAt" to System.currentTimeMillis())) {
      if (id != currentId) return
    } else if (!store.moveJob(id, "running", "status" to "stopping")) return
    if (id == currentId) end(context, Cut.USER)
  }

  /** Android's time is up: the run goes back in line and continues the next time the app is open. */
  fun later(context: Context) {
    if (currentId != null) end(context, Cut.LATER)
  }

  private fun end(context: Context, why: Cut) {
    if (cut == null) cut = why
    synchronized(waiter) { waiter.notifyAll() }
    val id = currentId
    // Again every few seconds: a stop that lands while gallery-dl is being loaded finds nothing to end yet.
    thread(isDaemon = true, name = "grabberx.stop") {
      while (currentId == id && cut != null) {
        Engine.stop(context)
        Thread.sleep(3000)
      }
    }
  }

  private fun pause(ms: Long) = synchronized(waiter) { if (cut == null) waiter.wait(ms) }

  /** Does one download to its end. Returns false when it was put back in line. */
  fun run(context: Context, job: Job): Boolean = synchronized(turn) {
    val store = Store.of(context)
    cut = null
    currentId = job.id
    try {
      Run(context, store, job).go()
    } finally {
      hold = null
      currentId = null
    }
  }

  private class Run(val context: Context, val store: Store, val job: Job) : LineSink {
    val root: File = store.root()
    val open = store.open
    val saved = AtomicInteger(job.saved)
    val skipped = AtomicInteger(job.skipped)
    val failed = AtomicInteger(job.failed)
    val requests = AtomicInteger()
    @Volatile var limitedUntil = 0L
    val errors = LinkedHashSet<String>()
    /** What tries at the file that is coming in ran into. */
    private val tries = LinkedHashSet<String>()
    /** Set while stories are read in a run that takes the posts too: what goes wrong there is kept apart, as on the PC. */
    @Volatile var storyErrors: LinkedHashSet<String>? = null
    /** Why the run has no stories. Kept with the job at once, for a run that goes on after the app was closed. */
    val lostStories = LinkedHashSet(job.reason?.lines().orEmpty())
    val browsed = store.browsedOf(job.id)
    var countsAt = 0L
    private val spec = JSONObject(job.spec)
    /** How far each step gets down the account's list. */
    private val walk = job.walk?.let(::JSONObject)
    @Volatile private var walking = 0
    /** What the account was called when the download began, which its addresses have. */
    private val username = spec.optString("account")
    var log: BufferedWriter? = null
    /** Reading a video's first picture takes a moment, and the next file needn't wait for it. */
    val recorder = Executors.newSingleThreadExecutor()

    fun go(): Boolean {
      // What a run that was cut off saved is skipped when it goes on. Counting those skips would end it there, with
      // everything older still missing, so a run that goes on reads the whole list.
      var steps = if (job.saved > 0) job.steps.map(::withoutCaughtUp) else job.steps
      var status = "done"
      // The next update asks for them again, so until then this one isn't done: the PC would take the account for complete.
      fun isMissingFiles() = walk != null && (walk.optBoolean("owes") || walk.optJSONArray("facts").let { all ->
        (0 until (all?.length() ?: 0)).mapNotNull { all?.optJSONObject(it) }.any { (it.optJSONArray("missed")?.length() ?: 0) > 0 || it.optBoolean("failed") }
      })
      var taken = false
      var reason: String? = null
      log = store.logOf(job.id).bufferedWriterAppending()
      var beat: Thread? = null
      val archive = ArchiveLocks.of(job.folder)
      var locked = false
      try {
        waitForTurn()
        // The PC's archive may be being copied in for this account: gallery-dl opens it only once that is done.
        while (cut == null && !locked) locked = archive.tryLock(1, TimeUnit.SECONDS)
        val startedAt = job.startedAt.takeIf { it > 0 } ?: System.currentTimeMillis()
        // Not when it was stopped, or another start took it, since it was read.
        taken = locked && cut == null && store.moveJob(job.id, "queued", "status" to "running", "startedAt" to startedAt)
        if (taken) {
          beat = thread(isDaemon = true, name = "grabberx.beat") { beats() }
          Engine.install(context)
          hold = null
          val cookies = Sessions.forRun(context)
          for (index in job.step until steps.size) {
            if (cut != null) break
            if (index > job.step) store.setJob(job.id, "step" to index)
            walking = index
            storyErrors = if (isStory(steps[index]) && !steps.all(::isStory)) LinkedHashSet() else null
            var code = Engine.run(context, if (browsed.exists()) Engine.browsedStep(steps[index], browsed) else steps[index], cookies, walkedSoFar(index), this)
            if (code == Engine.UNSUPPORTED && cut == null) {
              synchronized(this) { log?.write("grabberX: gallery-dl doesn't know this site, so its page is read instead.\n") }
              code = Engine.run(context, Engine.pageStep(steps[index], job.spec), cookies, sink = this)
            }
            if (code != 0 && code != Engine.STOPPED && code != Engine.FILES && cut == null && canAskById()) {
              // The account has a new username: its number still finds it, as on the PC.
              synchronized(this) { log?.write("grabberX: @$username isn't this account's username any more, so it is asked for by its number.\n") }
              errors.clear()
              storyErrors?.clear()
              failed.set(0)
              steps = steps.map(::stepById)
              code = Engine.run(context, steps[index], cookies, walkedSoFar(index), this)
            }
            if (code == Engine.STOPPED) break
            if (code == Engine.FILES) continue
            val lost = storyErrors
            // gallery-dl says which of TikTok's stories it couldn't read, and ends as if all was well.
            if (lost != null && cut == null && (code != 0 || lost.isNotEmpty())) {
              lostStories.addAll(lost.ifEmpty { listOf("[grabberX][error] The stories couldn't be read.") })
              store.setJob(job.id, "reason" to lostStories.joinToString("\n"))
              continue
            }
            if (code != 0) {
              status = "failed"
              break
            }
            if (lost == null && isStory(steps[index]) && errors.isNotEmpty()) {
              lostStories.addAll(errors)
              store.setJob(job.id, "reason" to lostStories.joinToString("\n"))
            }
          }
        }
      } catch (error: Exception) {
        Log.w(TAG, "A download on the phone failed.", error)
        status = "failed"
        onLine("stderr", "[grabberX][error] ${error.message ?: error.javaClass.simpleName}")
      } finally {
        if (locked) archive.unlock()
      }
      recorder.shutdown()
      recorder.awaitTermination(2, TimeUnit.MINUTES)
      beat?.interrupt()
      lease("end")
      synchronized(this) { log?.close(); log = null }
      if (!taken && cut == null) return true
      when (cut) {
        Cut.USER -> status = "stopped"
        Cut.LATER -> status = "queued"
        Cut.DISK -> { status = "failed"; reason = "diskFull" }
        null -> Unit
      }
      if (status == "done" && isMissingFiles()) {
        status = "failed"
        reason = (listOf(MISSING_FILES) + errors).joinToString("\n")
      }
      if (status == "failed" && reason == null) reason = errors.joinToString("\n").ifEmpty { null }
      if (status == "done" || status == "queued") reason = lostStories.joinToString("\n").ifEmpty { null }
      saveCounts(true)
      store.setJob(job.id, "status" to status, "reason" to reason, "endedAt" to if (status == "queued") 0L else System.currentTimeMillis())
      if (status == "queued") return false
      browsed.delete()
      // A run that comes back goes on with the part of a file it has; nothing else does.
      store.parts.listFiles()?.forEach { it.delete() }
      if (job.simulate) store.setJob(job.id, "synced" to true)
      return true
    }

    /** What was said of a step before it was cut off, for it to go on from there. */
    private fun walkedSoFar(index: Int): String = walk?.optJSONArray("facts")?.optJSONObject(index)?.toString().orEmpty()

    private fun noteWalk(facts: JSONObject) {
      if (walk == null) return
      val all = walk.optJSONArray("facts") ?: JSONArray().also { walk.put("facts", it) }
      while (all.length() < walking) all.put(JSONObject.NULL)
      all.put(walking, facts)
      store.setWalk(job, walk.toString())
    }

    private fun canAskById(): Boolean {
      val id = spec.optString("accountId")
      if (id.isEmpty() || id == username || spec.has("postId") || spec.optString("site") !in setOf("x", "instagram", "bluesky")) return false
      if (saved.get() > 0 || skipped.get() > 0) return false
      return (storyErrors ?: errors).any { it.contains(TAKEN) || NOT_FOUND.containsMatchIn(it) }
    }

    /** The step with the account's number in its address in place of the username (`stepById` in account-id.ts). */
    private fun stepById(argv: List<String>): List<String> {
      val id = spec.getString("accountId")
      val own = if (spec.optString("site") == "bluesky") id else "id:$id"
      val parts = argv.last().split('/').toMutableList()
      // A username can be a word of the address too, as "stories" is.
      val at = if (parts.getOrNull(3) == username) 3 else parts.lastIndexOf(username)
      if (at >= 0) parts[at] = own
      return argv.dropLast(1) + parts.joinToString("/")
    }

    /** Keeps the account's number for later downloads, and its new username (`learnAccount` in account-id.ts). */
    private fun noteAccount(id: String, name: String) {
      val now = spec.optString("account")
      val same = name.equals(now, true) || id.equals(now, true)
      if (!spec.has("accountId")) {
        if (!same) return
        spec.put("accountId", id)
      } else {
        if (same || spec.optString("accountId") != id) return
        spec.put("account", name).put("folder", job.folder)
      }
      store.setJob(job.id, "spec" to spec.toString())
    }

    /** Until the phone has internet, room, and the site to itself. */
    private fun waitForTurn() {
      while (cut == null) {
        if (store.root().apply { mkdirs() }.usableSpace < MIN_FREE_BYTES) {
          cut = Cut.DISK
          return
        }
        val net = context.getSystemService(ConnectivityManager::class.java)
        val why = if (net?.activeNetwork == null) "Waiting for internet" else lease("going")
        hold = why
        if (why == null) return
        pause(10_000)
      }
    }

    private fun beats() {
      try {
        while (true) {
          Thread.sleep(BEAT_MS)
          if (store.root().usableSpace < MIN_FREE_BYTES) end(context, Cut.DISK)
          val why = lease("going")
          hold = why
          Engine.pause(context, why != null)
        }
      } catch (error: InterruptedException) {
        return
      }
    }

    /**
     * Keeps the site for the phone while the PC can be reached: both use one sign-in, and the site counts their
     * requests together. Returns why the phone has to wait, or null to go on. A PC out of reach isn't asking anything.
     */
    private fun lease(state: String): String? {
      val count = requests.getAndSet(0)
      val limited = (limitedUntil - System.currentTimeMillis()) / 1000
      val body = JSONObject().put("site", job.site).put("state", state).put("requests", count)
      if (limited > 0) body.put("limitedFor", limited.coerceAtMost(86_400))
      return try {
        val answer = PcLink.of(context)?.post("/m/api/phone/lease", body) ?: return null
        if (answer.ok && !answer.body.optBoolean("go", true)) answer.body.optString("reason").ifEmpty { "The PC is downloading." } else null
      } catch (error: IOException) {
        requests.addAndGet(count)
        null
      }
    }

    override fun onLine(kind: String, text: String) {
      when (kind) {
        "event" -> return onEvent(JSONObject(text))
        "stdout" -> {
          if (text.isBlank()) return
          if (text.startsWith("# ")) {
            skipped.incrementAndGet()
            // Saved by a run that ended before it could be noted down.
            if (!job.simulate) recorder.execute { note(File(text.substring(2)), null, true) }
          } else {
            saved.incrementAndGet()
          }
          tries.clear()
        }
        // Not a failed file: the page is read next, and says so itself if it has nothing.
        "stderr" -> if (ERROR_LINE.containsMatchIn(text) && !text.startsWith(UNSUPPORTED_LINE)) {
          val apart = storyErrors
          if (FAILED_TRY.containsMatchIn(text)) {
            if (tries.size < ERRORS_KEPT) tries.add(text.take(400))
          } else {
            if (apart == null) failed.incrementAndGet()
            (apart ?: errors).let { kept -> (tries + text.take(400)).forEach { if (kept.size < ERRORS_KEPT) kept.add(it) } }
            tries.clear()
          }
        } else {
          ACCOUNT_LINE.find(text)?.let { noteAccount(it.groupValues[1], it.groupValues[2]) }
        }
      }
      synchronized(this) { log?.write("$text\n") }
      saveCounts(false)
    }

    private fun onEvent(event: JSONObject) {
      when (event.optString("t")) {
        "entry" -> {
          val (path, key) = event.getString("path") to event.getString("key")
          recorder.execute { note(File(path), key, false) }
        }
        "request" -> requests.incrementAndGet()
        "walk" -> noteWalk(event.getJSONObject("facts"))
        "wait" -> limitedUntil = System.currentTimeMillis() + event.optLong("seconds") * 1000
      }
    }

    private fun note(file: File, entry: String?, onlyNew: Boolean) {
      try {
        val inside = file.path.removePrefix("${root.path}/")
        val folder = inside.substringBefore('/')
        val path = inside.substringAfter('/', "")
        if (inside == file.path || path.isEmpty() || !file.isFile || !MediaInfo.isMedia(file)) return
        if (onlyNew && store.hasFile(folder, path)) return
        val record = SavedFile(folder, path, job.site, job.id, entry, file.length(), file.lastModified(), open, null, 0)
        val info = MediaInfo.read(file, store.thumbOf(record))
        store.addFile(record, info.width, info.height, info.seconds)
        if (open) MediaScannerConnection.scanFile(context, arrayOf(file.path), null, null)
      } catch (error: Throwable) {
        // Throwable: an error on this thread would end the whole app, and the file would be read again on resume.
        Log.w(TAG, "A saved file couldn't be noted down.", error)
      }
    }

    private fun saveCounts(always: Boolean) {
      val now = System.currentTimeMillis()
      synchronized(this) {
        if (!always && now - countsAt < 1000) return
        countsAt = now
        log?.flush()
      }
      store.setJob(job.id, "saved" to saved.get(), "skipped" to skipped.get(), "failed" to failed.get())
      WorkService.refresh(context)
    }
  }

  /** Whether a step reads stories or highlights, which have a mark of their own in the archive (`storyArchivePrefix`). */
  private fun isStory(argv: List<String>) = argv.any { it.contains(".archive-prefix=") && it.endsWith("story_") }

  /** The arguments without "-T n", which ends a run after n files that are here already. */
  private fun withoutCaughtUp(argv: List<String>): List<String> {
    val at = argv.indexOf("-T")
    return if (at < 0) argv else argv.take(at) + argv.drop(at + 2)
  }

  private fun File.bufferedWriterAppending() = java.io.FileOutputStream(this, true).bufferedWriter()
}
