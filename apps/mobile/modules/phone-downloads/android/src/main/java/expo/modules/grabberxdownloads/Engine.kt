package expo.modules.grabberxdownloads

import android.content.Context
import com.chaquo.python.PyObject
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.zip.ZipInputStream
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
  private const val INDEX = "https://pypi.org/pypi/gallery-dl/json"
  private const val MAX_BYTES = 30L * 1024 * 1024
  private const val CHECK_EVERY_MS = 3 * 24 * 60 * 60 * 1000L
  const val STOPPED = -2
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

  private fun fetchNewest(context: Context, have: String?): String {
    val index = JSONObject(String(fetch(INDEX), Charsets.UTF_8))
    val version = index.getJSONObject("info").getString("version")
    if (!Regex("[0-9][0-9a-z.]*").matches(version)) throw IOException("PyPI named an odd version.")
    if (version == have) return version
    // A run going now may be using that very folder, left from before a newer one replaced it: next time.
    if (have != null && running > 0 && File(Store.of(context).engines, version).exists()) return have
    val urls = index.getJSONArray("urls")
    val wheel = (0 until urls.length()).map(urls::getJSONObject).firstOrNull { it.optString("packagetype") == "bdist_wheel" }
      ?: throw IOException("PyPI has no package of gallery-dl $version.")
    val data = fetch(wheel.getString("url"))
    val sum = MessageDigest.getInstance("SHA-256").digest(data).joinToString("") { "%02x".format(it) }
    if (sum != wheel.getJSONObject("digests").getString("sha256")) throw IOException("gallery-dl arrived damaged.")

    val engines = Store.of(context).engines
    val fresh = File(engines, ".new").apply { deleteRecursively() }
    unpack(data, fresh)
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

  private fun unpack(data: ByteArray, into: File) {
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
    if (!File(into, "gallery_dl/__init__.py").exists()) throw IOException("The package isn't gallery-dl.")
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

  /** Runs gallery-dl and returns its exit code, or `STOPPED`. Blocks; one run at a time. */
  fun run(context: Context, argv: List<String>, cookies: JSONObject, sink: LineSink): Int {
    val site = synchronized(installing) {
      (current(context) ?: throw IOException("gallery-dl isn't installed.")).also { running++ }
    }
    try {
      val cache = File(Store.of(context).home, "cache.sqlite3")
      return module(context).callAttr("run", org.json.JSONArray(argv).toString(), cookies.toString(), site.path, cache.path, sink).toInt()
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

  fun stop(context: Context): Boolean = Python.isStarted() && module(context).callAttr("stop").toBoolean()

  /** Holds the run's next request back, or lets it go on. */
  fun pause(context: Context, on: Boolean): Boolean = Python.isStarted() && module(context).callAttr("pause", on).toBoolean()
}
