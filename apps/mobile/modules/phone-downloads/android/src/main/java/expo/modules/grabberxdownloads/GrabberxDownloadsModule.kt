package expo.modules.grabberxdownloads

import android.content.Context
import android.media.MediaScannerConnection
import android.util.Log
import androidx.core.os.bundleOf
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.IOException
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

/** Downloads on the phone itself, and their sync with the PC (ADR-36). */
class GrabberxDownloadsModule : Module() {
  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw IllegalStateException("No context")

  override fun definition() = ModuleDefinition {
    Name("GrabberxDownloads")

    Events("onChange")

    OnCreate { Changes.listener = { what -> sendEvent("onChange", bundleOf("what" to what.toList())) } }
    OnDestroy { Changes.listener = null }

    // JSON text, read once on the JS side: these lists are long, and one string crosses faster than a map of maps.
    AsyncFunction("state") { state().toString() }
    AsyncFunction("files") { if (Store.hasDatabase(context)) Store.of(context).filesJson() else "[]" }
    AsyncFunction("accounts") { if (Store.hasDatabase(context)) Store.of(context).accountsJson() else "[]" }
    AsyncFunction("walks") { folder: String -> Store.of(context).walksJson(folder) }
    AsyncFunction("archive") { folder: String -> Store.of(context).archiveLines(folder) }
    AsyncFunction("log") { id: String -> Sync.tail(Store.of(context).logOf(id)) }

    AsyncFunction("enqueue") { jobs: String ->
      val store = Store.of(context)
      val list = JSONArray(jobs)
      for (index in 0 until list.length()) {
        val job = list.getJSONObject(index)
        store.addJob(job)
        if (!job.optBoolean("simulate")) Checks.drop(context, job.getString("folder"))
      }
      WorkService.start(context)
    }

    AsyncFunction("stop") { id: String -> Downloads.stop(context, id) }
    AsyncFunction("forget") { id: String -> Store.of(context).forgetJob(id) }

    AsyncFunction("check") { Checks.json(context) }
    /** False when Android didn't let it start; nothing is left of it then. */
    AsyncFunction("startCheck") { plan: String ->
      Checks.begin(context, JSONObject(plan))
      val started = !Checks.hasWork(context) || WorkService.start(context)
      if (!started) Checks.stop(context)
      started
    }
    AsyncFunction("stopCheck") { Checks.stop(context) }

    /** When the app opens or the PC comes back: goes on with what was cut off, and syncs. */
    AsyncFunction("resume") { pcThere: Boolean ->
      val store = Store.of(context)
      if (store.nextJob() != null || Checks.hasWork(context) || (pcThere && store.unsyncedJobs().isNotEmpty())) {
        WorkService.start(context)
      } else {
        // Only reading what the PC has: done with the app open, so it needs no notification.
        if (pcThere) thread { Sync.run(context) { false } }
        true
      }
    }

    /** When this phone does the PC's schedule by itself, in Unix milliseconds; 0 for never. */
    AsyncFunction("planAway") { dueAt: Double, unmetered: Boolean -> AwayWork.plan(context, dueAt.toLong(), unmetered) }

    AsyncFunction("dropMissing") { Store.of(context).dropMissing() }

    AsyncFunction("updateEngine") { Engine.install(context, true) }
    AsyncFunction("engineBytes") { Engine.bytes(context).toDouble() }
    AsyncFunction("removeEngine") { Engine.remove(context) }

    /** Asks gallery-dl about a link. On a thread of its own, so nothing else waits for the site. */
    AsyncFunction("ask") { argv: List<String>, promise: Promise ->
      thread(name = "grabberx.asking") {
        val answer = try {
          Engine.ask(context, argv)
        } catch (error: Exception) {
          Log.w("grabberX", "A link couldn't be looked up.", error)
          null
        }
        promise.resolve(answer)
      }
    }

    AsyncFunction("signIn") { site: String, promise: Promise ->
      val asked = SignInSite.of(site)
      val activity = appContext.currentActivity
      if (asked == null || activity == null) return@AsyncFunction promise.resolve(false)
      SignInActivity.open(activity, asked) { done ->
        Changes.tell("jobs")
        promise.resolve(done)
      }
    }.runOnQueue(Queues.MAIN)

    /** Shows a page to the person, for a check only they can pass, and keeps what it holds for the run `id`. */
    AsyncFunction("readPage") { url: String, id: String, promise: Promise ->
      val activity = appContext.currentActivity ?: return@AsyncFunction promise.resolve(false)
      val store = Store.of(context)
      store.dropBrowsed()
      PageActivity.open(activity, url, store.browsedOf(id)) { done -> promise.resolve(done) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("signOut") { site: String ->
      SignInSite.of(site)?.let { Sessions.remove(context, it) }
      Changes.tell("jobs")
    }

    /** Deletes the phone's copies of these files, given as [folder, path]. Returns how many were there. */
    AsyncFunction("deleteFiles") { files: List<List<String>> ->
      val store = Store.of(context)
      files.mapNotNull { (folder, path) -> store.file(folder, path) }.onEach(store::deleteFile).size
    }

    /** The PC moved these files from one of its folders to another. Returns how many followed, -1 while they are in use. */
    AsyncFunction("moveToFolder") { from: String, to: String, paths: List<String> -> moveToFolder(from, to, paths) }

    /** Deletes the phone's copies of everything the PC has. */
    AsyncFunction("freeSynced") {
      val store = Store.of(context)
      store.allFiles().filter { it.sent == 1 }.onEach(store::deleteFile).sumOf { it.size }.toDouble()
    }

    /** Shows the files to the phone's gallery or hides them, the ones already here included. */
    AsyncFunction("setOpen") { open: Boolean -> setOpen(open) }
  }

  private fun state(): JSONObject {
    val store = Store.of(context)
    val jobs = JSONArray()
    for (job in store.jobs(100)) {
      jobs.put(
        JSONObject()
          .put("id", job.id)
          .put("folder", job.folder)
          .put("site", job.site)
          .put("spec", JSONObject(job.spec))
          .put("status", job.status)
          .put("step", job.step)
          .put("steps", job.steps.size)
          .put("saved", job.saved)
          .put("skipped", job.skipped)
          .put("failed", job.failed)
          .put("createdAt", job.createdAt)
          .put("startedAt", job.startedAt)
          .put("endedAt", job.endedAt)
          .put("reason", job.reason ?: JSONObject.NULL)
          .put("synced", job.synced),
      )
    }
    val (waiting, bytes) = store.waiting()
    val (files, total, onPc) = store.totals()
    val sync = JSONObject()
      .put("running", Sync.running)
      .put("problem", Sync.problem ?: JSONObject.NULL)
      .put("at", Sync.syncedAt)
      .put("waiting", waiting)
      .put("waitingBytes", bytes)
    return JSONObject()
      .put("jobs", jobs)
      .put("hold", Downloads.hold ?: JSONObject.NULL)
      .put("sync", sync)
      .put("engine", Engine.version(context) ?: JSONObject.NULL)
      .put("signedIn", JSONArray(Sessions.signedIn(context)))
      .put("open", store.open)
      .put("canOpen", store.canOpen)
      .put("bytes", total)
      .put("syncedBytes", onPc)
      .put("files", files)
      .put("root", store.root().path)
      .put("archives", store.archives.path)
      .put("parts", store.parts.path)
      .put("captions", store.captions.path)
  }

  private fun moveToFolder(from: String, to: String, paths: List<String>): Int {
    val store = Store.of(context)
    if (store.jobs().any { it.folder.equals(from, true) && it.status in setOf("queued", "running", "stopping") }) return -1
    var moved = 0
    val idle = Sync.whileIdle {
      for (path in paths) {
        val file = store.file(from, path) ?: continue
        if (!store.moveToFolder(file, to)) continue
        moved += 1
        if (file.open) {
          val places = arrayOf(store.fileOf(file).path, store.fileOf(file.copy(folder = to)).path)
          MediaScannerConnection.scanFile(context, places, null, null)
        }
      }
    }
    return if (idle) moved else -1
  }

  private fun setOpen(open: Boolean) {
    val store = Store.of(context)
    if (open == store.open) return
    if (open && !store.canOpen) throw IOException("This needs Android 11 or later.")
    if (store.jobs().any { it.status in setOf("queued", "running", "stopping") }) {
      throw IOException("Wait until this phone's downloads are done.")
    }
    val moved = Sync.whileIdle { moveFiles(store, open) }
    if (!moved) throw IOException("Wait until this phone has sent its files to the PC.")
    Changes.tell("files")
  }

  private fun moveFiles(store: Store, open: Boolean) {
    store.open = open
    for (file in store.allFiles().filter { it.open != open }) {
      val from = store.fileOf(file)
      val to = store.fileOf(file.copy(open = open))
      if (!from.exists()) continue
      to.parentFile?.mkdirs()
      if (!from.renameTo(to)) {
        // Between the app's own storage and the shared one a move is a copy.
        from.copyTo(to, overwrite = true)
        if (to.length() != from.length()) throw IOException("${file.path} couldn't be moved.")
        from.delete()
      }
      to.setLastModified(file.mtime)
      store.setFile(file, "open" to open)
      MediaScannerConnection.scanFile(context, arrayOf(from.path, to.path), null, null)
    }
  }
}
