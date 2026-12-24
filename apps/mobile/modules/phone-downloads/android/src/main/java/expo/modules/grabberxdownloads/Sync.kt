package expo.modules.grabberxdownloads

import android.content.Context
import android.util.Log
import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.security.MessageDigest
import java.time.Instant
import org.json.JSONObject

/**
 * Brings the phone and the PC together: the phone learns what the PC has, then sends what it downloaded itself. Only
 * ever adds to the PC; nothing deleted on one side is deleted on the other.
 */
object Sync {
  private const val PART_BYTES = 8 * 1024 * 1024
  private const val LOG_BYTES = 200 * 1024
  private const val TRIES = 3

  @Volatile var running = false
    private set
  /** Why the last sync couldn't finish: "unreachable", "unpaired", "old", "forbidden", "full" or the PC's words. */
  @Volatile var problem: String? = null
    private set
  @Volatile var syncedAt = 0L
    private set
  /** Files are moving between the app's own storage and the gallery, which a sync must not start under. */
  @Volatile private var moving = false

  private class Halt(val why: String) : Exception(why)

  /**
   * Runs `block` while no sync runs, and none starts until it is done. False, without running it, when one is running:
   * a sync reads where each file is, and a file moved under it would look deleted.
   */
  fun whileIdle(block: () -> Unit): Boolean {
    synchronized(this) {
      if (running || moving) return false
      moving = true
    }
    try {
      block()
    } finally {
      moving = false
    }
    return true
  }

  /** True when the phone and the PC have each other's files. Only one at a time; a second call returns at once. */
  fun run(context: Context, stopped: () -> Boolean): Boolean {
    synchronized(this) {
      if (running || moving) return false
      running = true
    }
    Changes.tell("sync")
    try {
      val link = PcLink.of(context) ?: throw Halt("unpaired")
      val store = Store.of(context)
      learn(store, link, stopped)
      // What was just sent changes how the PC goes on with those accounts.
      if (send(store, link, stopped)) learn(store, link, stopped)
      problem = null
      syncedAt = System.currentTimeMillis()
      return !stopped() && store.waiting().first == 0
    } catch (halt: Halt) {
      problem = halt.why
    } catch (error: IOException) {
      problem = "unreachable"
    } catch (error: Exception) {
      Log.w(TAG, "The sync with the PC failed.", error)
      problem = "failed"
    } finally {
      running = false
      Changes.tell("sync")
    }
    return false
  }

  private fun check(answer: PcAnswer): PcAnswer {
    if (answer.ok) return answer
    throw Halt(
      when (answer.status) {
        401 -> "unpaired"
        403 -> "forbidden"
        404 -> "old"
        507 -> "full"
        else -> answer.error
      },
    )
  }

  /** How each of the PC's accounts is updated now, and what its archive holds. */
  private fun learn(store: Store, link: PcLink, stopped: () -> Boolean) {
    store.setAccounts(check(link.get("/m/api/phone/accounts", 60_000)).body.getJSONArray("accounts"))
    for ((folder, stamp) in store.unseeded()) {
      if (stopped()) return
      // gallery-dl has the archive of a running download open. One that is about to start waits for this lock, and one
      // that holds it is left alone until the next sync.
      val lock = ArchiveLocks.of(folder)
      if (!lock.tryLock()) continue
      try {
        if (store.jobs().any { it.folder.equals(folder, true) && it.status in setOf("running", "stopping") }) continue
        if (link.lines("/m/api/phone/archive${PcLink.query("account" to folder)}") { store.seedArchive(folder, it) }) store.setSeeded(folder, stamp)
      } finally {
        lock.unlock()
      }
    }
  }

  /** Returns whether the PC took anything over. */
  private fun send(store: Store, link: PcLink, stopped: () -> Boolean): Boolean {
    // Once one of an account's runs can't be finished, its later ones wait: the PC would take them for all there is.
    val behind = mutableSetOf<String>()
    var busy: String? = null
    var any = false
    // A PC from before stories and TikTok refuses a run of them. It waits for the PC's update, and the others don't.
    fun taken(job: Job, status: String): Boolean {
      var answer = link.post("/m/api/phone/run", describe(store, job, status))
      // One from before these fields refuses them, and takes the run without.
      if (answer.status == 400 && NEWER.any(JSONObject(job.spec)::has)) answer = link.post("/m/api/phone/run", describe(store, job, status, false))
      if (answer.status == 400 && isNew(job)) return false
      check(answer)
      return true
    }
    for (job in store.unsyncedJobs()) {
      if (stopped()) return any
      val account = job.folder.lowercase()
      if (account in behind) continue
      val files = store.unsentOf(job.id)
      // First, so the PC knows there is a gap while files are still on their way (phone-sync.ts).
      if (files.isNotEmpty() && !taken(job, "arriving")) {
        busy = "old"
        behind.add(account)
        continue
      }
      for (file in files) {
        if (stopped()) return any
        val wait = sendFile(store, link, file)
        if (wait != null) {
          busy = wait
          behind.add(account)
          break
        }
      }
      if (account in behind) continue
      if (!taken(job, job.status)) {
        busy = "old"
        behind.add(account)
        continue
      }
      store.setJob(job.id, "synced" to true)
      any = true
    }
    if (busy != null) throw Halt(busy)
    return any
  }

  /** What a run's settings can hold since the version after TikTok and stories. */
  private val NEWER = listOf("accountId", "ownMedia")

  private fun isNew(job: Job): Boolean = JSONObject(job.spec).let { it.optString("site") == "tiktok" || it.has("content") || it.has("ownContent") }

  private fun describe(store: Store, job: Job, status: String, whole: Boolean = true): JSONObject {
    val counts = JSONObject().put("saved", job.saved).put("skipped", job.skipped).put("failed", job.failed)
    val end = job.endedAt.takeIf { it > 0 } ?: job.createdAt
    val start = job.startedAt.takeIf { it > 0 } ?: end
    return JSONObject()
      .put("id", job.id)
      .put("spec", JSONObject(job.spec).apply { if (!whole) NEWER.forEach(::remove) })
      .put("status", status)
      .put("counts", counts)
      .put("startedAt", Instant.ofEpochMilli(start).toString())
      .put("endedAt", Instant.ofEpochMilli(end).toString())
      .put("diskFull", job.reason == "diskFull")
      .apply { if (job.status == "done" && job.reason != null) put("storyFailed", true) }
      .put("log", tail(store.logOf(job.id)))
  }

  fun tail(file: File, bytes: Int = LOG_BYTES): String {
    if (!file.exists()) return ""
    RandomAccessFile(file, "r").use { log ->
      val from = maxOf(0, log.length() - bytes)
      log.seek(from)
      val data = ByteArray((log.length() - from).toInt())
      log.readFully(data)
      val text = String(data, Charsets.UTF_8)
      return if (from > 0) text.substringAfter('\n') else text
    }
  }

  /** Sends one file in parts. Null when it is done with, or why the account has to wait. */
  private fun sendFile(store: Store, link: PcLink, file: SavedFile): String? {
    val source = store.fileOf(file)
    if (!source.exists()) {
      // Moved to or from the gallery since this row was read: it is sent next time, from where it is now.
      if (store.fileOf(file.copy(open = !file.open)).exists()) return null
      store.deleteFile(file)
      return null
    }
    val size = source.length()
    val sha256 = file.sha256?.takeIf { size == file.size } ?: hash(source).also { store.setFile(file, "sha256" to it, "size" to size) }
    var offset = 0L
    var tries = 0
    while (true) {
      val length = minOf(PART_BYTES.toLong(), size - offset).toInt()
      val query = PcLink.query(
        "account" to file.folder, "path" to file.path, "size" to size, "mtime" to file.mtime.coerceAtLeast(0),
        "sha256" to sha256, "offset" to offset, "entry" to file.entry,
      )
      val answer = source.inputStream().use { input ->
        var left = offset
        while (left > 0) left -= input.skip(left).also { if (it <= 0) throw IOException("The file is shorter than it was.") }
        link.postBytes("/m/api/phone/file$query", input, length)
      }
      when {
        answer.ok && answer.body.optBoolean("done") -> {
          store.setFile(file, "sent" to 1)
          return null
        }
        answer.ok -> {
          val have = answer.body.getLong("have")
          // The PC has another part than this one was: go on from there, but not forever.
          if (have != offset + length && ++tries > TRIES) return "The PC couldn't take ${file.path}."
          offset = have
        }
        answer.status == 409 -> return answer.error
        answer.status == 422 || answer.status == 413 -> {
          if (++tries > TRIES) return answer.error
          offset = 0
        }
        // A kind of file or name the PC never keeps. Waiting wouldn't help, and the rest shouldn't wait for it.
        answer.status == 400 -> {
          Log.w(TAG, "The PC refused a file: ${answer.error}")
          store.setFile(file, "sent" to 2)
          return null
        }
        else -> check(answer)
      }
    }
  }

  private fun hash(file: File): String {
    val digest = MessageDigest.getInstance("SHA-256")
    file.inputStream().use { input ->
      val buffer = ByteArray(256 * 1024)
      while (true) {
        val count = input.read(buffer)
        if (count < 0) break
        digest.update(buffer, 0, count)
      }
    }
    return digest.digest().joinToString("") { "%02x".format(it) }
  }
}

/** One per account folder, so seeding its archive from the PC and gallery-dl writing it never happen at once. */
object ArchiveLocks {
  private val locks = java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.locks.ReentrantLock>()

  fun of(folder: String): java.util.concurrent.locks.ReentrantLock =
    locks.computeIfAbsent(folder.lowercase()) { java.util.concurrent.locks.ReentrantLock() }
}
