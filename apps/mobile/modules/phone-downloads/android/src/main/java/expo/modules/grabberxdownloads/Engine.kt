package expo.modules.grabberxdownloads

import android.content.Context
import android.util.Log
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.atomic.AtomicBoolean
import java.util.zip.ZipInputStream
import kotlin.concurrent.thread
import org.json.JSONObject

/** What a run says: lines of "stdout" and "stderr" as on the PC, and "event" lines of JSON (grabberx_engine.py). */
fun interface LineSink {
  fun onLine(kind: String, text: String)
}

/**
 * gallery-dl on the phone. It isn't part of the app: the first download fetches it from PyPI, where its makers publish
 * it, and it is kept up to date from there, since a site that changes breaks an old one.
 */
object Engine {
  /** gallery-dl's own exit code for an address it has no extractor for. */
  const val UNSUPPORTED = 64
  private const val MAX_BYTES = 30L * 1024 * 1024
  private const val CHECK_EVERY_MS = 3 * 24 * 60 * 60 * 1000L
  const val STOPPED = -2
  /** The whole list was looked at, but not every file could be downloaded (grabberx_walk.py). */
  const val FILES = -4
  private val installing = Any()
  /** Runs going now, which import gallery-dl's modules from its folder as they need them. Guarded by `installing`. */
  private var running = 0
  /** An update came while a run was going: the folders it replaced go once no run is left. Guarded by `installing`. */
  private var oldToDrop = false

  private fun module(context: Context): PyObject {
    synchronized(this) { if (!Python.isStarted()) Python.start(AndroidPlatform(context.applicationContext)) }
    return Python.getInstance().getModule("grabberx_engine")
  }

  private fun current(context: Context): File? =
    Store.of(context).engines.listFiles { file -> File(file, "gallery_dl/__init__.py").exists() && !file.name.startsWith(".") }
      ?.maxByOrNull { it.lastModified() }

  fun version(context: Context): String? = current(context)?.name

  /** Fetches the newest gallery-dl when there is none, or when `always` or the last look was days ago. Returns its version. */
  fun install(context: Context, always: Boolean = false): String = synchronized(installing) {
    val have = current(context)
    val prefs = context.getSharedPreferences("grabberx.phone-downloads", Context.MODE_PRIVATE)
    val looked = prefs.getLong("engineCheckedAt", 0)
    if (have != null && !always && System.currentTimeMillis() - looked < CHECK_EVERY_MS) return have.name
    val found = try {
      fetchNewest(context, have?.name)
    } catch (error: Exception) {
      // An old one that works is better than none while PyPI can't be reached.
      if (have != null && !always) return have.name
      throw if (error is IOException) error else IOException("gallery-dl couldn't be installed: ${error.message}", error)
    }
    prefs.edit().putLong("engineCheckedAt", System.currentTimeMillis()).apply()
    found
  }

  fun bytes(context: Context): Long = Store.of(context).engines.walkTopDown().filter { it.isFile }.sumOf { it.length() }

  /** Deletes gallery-dl; the next download fetches it again. False while a run uses it, or while it is being fetched. */
  fun remove(context: Context): Boolean = synchronized(installing) {
    if (running > 0) return false
    Store.of(context).engines.listFiles()?.forEach { it.deleteRecursively() }
    Changes.tell("jobs")
    true
  }

  /**
   * The folder with yt-dlp, which finds the videos of a page (grabberx_page.py). Fetched when a page is first read, and
   * kept up to date like gallery-dl. Null when it can't be had: the page's pictures don't need it.
   */
  fun ytdlp(context: Context): File? = synchronized(installing) {
    // Named with a dot, so that gallery-dl's own folders are told apart from it.
    val home = File(Store.of(context).engines, ".yt-dlp")
    val have = home.listFiles { file -> File(file, "yt_dlp/__init__.py").exists() }?.maxByOrNull { it.lastModified() }
    if (have != null && System.currentTimeMillis() - have.lastModified() < CHECK_EVERY_MS) return have
    try {
      val (version, wheel) = newest("yt-dlp")
      val target = File(home, version)
      if (target != have) {
        val fresh = File(home, ".new").apply { deleteRecursively() }
        unpack(download("yt-dlp", wheel), fresh, "yt_dlp")
        if (!fresh.renameTo(target)) throw IOException("yt-dlp couldn't be put in place.")
        // One download goes at a time, and it asks for this before it starts, so nothing uses the old one.
        have?.deleteRecursively()
      }
      target.setLastModified(System.currentTimeMillis())
      Changes.tell("jobs")
      target
    } catch (error: Exception) {
      Log.w("grabberX", "yt-dlp couldn't be fetched.", error)
      have
    }
  }

  /** The newest version of a package on PyPI, and its wheel there. */
  private fun newest(name: String): Pair<String, JSONObject> {
    val index = JSONObject(String(fetch("https://pypi.org/pypi/$name/json"), Charsets.UTF_8))
    val version = index.getJSONObject("info").getString("version")
    if (!Regex("[0-9][0-9a-z.]*").matches(version)) throw IOException("PyPI named an odd version.")
    val urls = index.getJSONArray("urls")
    val wheel = (0 until urls.length()).map(urls::getJSONObject).firstOrNull { it.optString("packagetype") == "bdist_wheel" }
      ?: throw IOException("PyPI has no package of $name $version.")
    return version to wheel
  }

  private fun download(name: String, wheel: JSONObject): ByteArray {
    val data = fetch(wheel.getString("url"))
    val sum = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
    if (sum != wheel.getJSONObject("digests").getString("sha256")) throw IOException("$name arrived damaged.")
    return data
  }

  private fun fetchNewest(context: Context, have: String?): String {
    val (version, wheel) = newest("gallery-dl")
    if (version == have) return version
    // A run going now may be using that very folder, left from before a newer one replaced it: next time.
    if (have != null && running > 0 && File(Store.of(context).engines, version).exists()) return have
    val data = download("gallery-dl", wheel)

    val engines = Store.of(context).engines
    val fresh = File(engines, ".new").apply { deleteRecursively() }
    unpack(data, fresh, "gallery_dl")
    val target = File(engines, version).apply { deleteRecursively() }
    if (!fresh.renameTo(target)) throw IOException("gallery-dl couldn't be put in place.")
    target.setLastModified(System.currentTimeMillis())
    // A run going now still loads modules from its folder; deleting it would fail that run partway.
    if (running > 0) oldToDrop = true else dropOld(engines, target)
    Changes.tell("jobs")
    return version
  }

  private fun dropOld(engines: File, keep: File) {
    engines.listFiles()?.filter { it != keep && !it.name.startsWith(".") }?.forEach { it.deleteRecursively() }
  }

  private fun unpack(data: ByteArray, into: File, module: String) {
    val base = into.canonicalPath + File.separator
    ZipInputStream(data.inputStream()).use { zip ->
      while (true) {
        val entry = zip.nextEntry ?: break
        val file = File(into, entry.name)
        if (!file.canonicalPath.startsWith(base)) throw IOException("The package has a file outside its folder.")
        if (entry.isDirectory) continue
        file.parentFile?.mkdirs()
        file.outputStream().use { zip.copyTo(it) }
      }
    }
    if (!File(into, "$module/__init__.py").exists()) throw IOException("The package isn't $module.")
  }

  private fun fetch(url: String): ByteArray {
    if (!url.startsWith("https://")) throw IOException("Not a safe address.")
    val connection = URL(url).openConnection() as HttpURLConnection
    try {
      connection.connectTimeout = 15_000
      connection.readTimeout = 30_000
      if (connection.responseCode != 200) throw IOException("PyPI answered ${connection.responseCode}.")
      if (connection.contentLengthLong > MAX_BYTES) throw IOException("The package is too large.")
      // An answer sent in chunks gives no length first, so the limit holds as it is read too.
      return connection.inputStream.use { input ->
        val out = java.io.ByteArrayOutputStream()
        val buffer = ByteArray(64 * 1024)
        while (true) {
          val count = input.read(buffer)
          if (count < 0) break
          if (out.size() + count > MAX_BYTES) throw IOException("The package is too large.")
          out.write(buffer, 0, count)
        }
        out.toByteArray()
      }
    } finally {
      connection.disconnect()
    }
  }

  /**
   * The same arguments for a site gallery-dl doesn't know: its page is read instead, as `pageStep` in command.ts does on
   * the PC. There is no ffmpeg here to join a video with its sound, so a file that has both is taken.
   */
  fun pageStep(argv: List<String>, spec: String): List<String> {
    // A page with a player gives nothing before the person opened it (PageActivity), and never holds up an update.
    val option = if (JSONObject(spec).optString("media") == "images") "extractor.page.videos=false" else "extractor.page.hold=first"
    return argv.dropLast(1) + listOf("-o", option, "page:${argv.last()}")
  }

  /** A page step that takes what `PageActivity` read instead of asking the site, as `browsedStep` in command.ts (ADR-43). */
  fun browsedStep(argv: List<String>, saved: File): List<String> =
    argv.dropLast(1) + listOf("-o", "extractor.page.saved=${saved.path}", "page:${argv.last()}")

  /**
   * Runs gallery-dl and returns its exit code, `STOPPED` or `FILES`. Blocks; one run at a time. `before`: how far this very
   * step got before it was cut off, as its "walk" event said.
   */
  fun run(context: Context, argv: List<String>, cookies: JSONObject, before: String = "", sink: LineSink): Int {
    val videos = if (argv.last().startsWith("page:")) ytdlp(context)?.path.orEmpty() else ""
    val site = synchronized(installing) {
      (current(context) ?: throw IOException("gallery-dl isn't installed.")).also { running++ }
    }
    try {
      val cache = File(Store.of(context).home, "cache.sqlite3")
      return module(context).callAttr("run", org.json.JSONArray(argv).toString(), cookies.toString(), site.path, cache.path, sink, videos, before).toInt()
    } finally {
      synchronized(installing) {
        running--
        if (running == 0 && oldToDrop) {
          oldToDrop = false
          current(context)?.let { dropOld(Store.of(context).engines, it) }
        }
      }
    }
  }

  private const val ASK_MS = 30_000L
  private const val ASK_CHARS = 8 * 1024 * 1024

  /** What gallery-dl prints for a short question, such as whose post a link is of. Null when it can't say, or while a download runs. */
  fun ask(context: Context, argv: List<String>): String? {
    if (synchronized(installing) { running > 0 }) return null
    install(context)
    val out = StringBuilder()
    val done = AtomicBoolean(false)
    val clock = thread(isDaemon = true, name = "grabberx.ask") {
      try {
        Thread.sleep(ASK_MS)
        if (!done.get()) stop(context)
      } catch (error: InterruptedException) {
        // It answered in time.
      }
    }
    try {
      val code = run(context, argv, Sessions.forRun(context)) { kind, text -> if (kind == "stdout" && out.length < ASK_CHARS) out.append(text).append('\n') }
      return if (code == 0) out.toString() else null
    } finally {
      done.set(true)
      clock.interrupt()
    }
  }

  fun stop(context: Context): Boolean = Python.isStarted() && module(context).callAttr("stop").toBoolean()

  /** Holds the run's next request back, or lets it go on. */
  fun pause(context: Context, on: Boolean): Boolean = Python.isStarted() && module(context).callAttr("pause", on).toBoolean()
}
