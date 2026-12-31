package expo.modules.grabberxdownloads

import android.content.ContentValues
import android.content.Context
import android.database.Cursor
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import android.os.Environment
import java.io.File
import org.json.JSONArray
import org.json.JSONObject

const val TAG = "grabberX"

/** An account folder's name, as the PC allows them; never a way out of the library. */
private val FOLDER_NAME = Regex("[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}")

/** One download the phone does or did by itself. */
data class Job(
  val id: String,
  val folder: String,
  val site: String,
  /** The job as the app described it, sent to the PC unread. */
  val spec: String,
  /** Each step's gallery-dl arguments. */
  val steps: List<List<String>>,
  val simulate: Boolean,
  val status: String,
  val step: Int,
  val saved: Int,
  val skipped: Int,
  val failed: Int,
  val createdAt: Long,
  val startedAt: Long,
  val endedAt: Long,
  val reason: String?,
  val synced: Boolean,
  /** What it was asked to read of the account's list, and how far it got (`Walk` in phone-walk.ts). Null when it says nothing of that. */
  val walk: String?,
  val walkKey: String?,
)

/** A file the phone downloaded, and what the PC needs to take it over. */
data class SavedFile(
  val folder: String,
  val path: String,
  val site: String,
  val job: String,
  val entry: String?,
  val size: Long,
  val mtime: Long,
  val open: Boolean,
  val sha256: String?,
  val sent: Int,
)

/**
 * Where everything the phone downloaded is kept, and the record of it. All of it stays out of Android's backups:
 * a restored copy on another phone would name files that aren't there.
 */
class Store private constructor(private val context: Context) :
  SQLiteOpenHelper(context, File(home(context), "phone.db").path, null, 2) {

  val home: File = home(context)
  val archives = File(home, "archives").apply { mkdirs() }
  val parts = File(home, "parts").apply { mkdirs() }
  val logs = File(home, "logs").apply { mkdirs() }
  val captions = File(home, "captions").apply { mkdirs() }
  val thumbs = File(home, "thumbs").apply { mkdirs() }
  val engines = File(home, "gallery-dl").apply { mkdirs() }
  private val privateRoot = File(home, "library").apply { mkdirs() }

  /** Where other apps see the files. Android 11 is the first to let an app write its own files there directly. */
  private val openRoot = File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES), "grabberX")

  private val prefs = context.getSharedPreferences("grabberx.phone-downloads", Context.MODE_PRIVATE)

  val canOpen: Boolean get() = android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.R
  var open: Boolean
    get() = canOpen && prefs.getBoolean("open", false)
    set(value) = prefs.edit().putBoolean("open", value).apply()

  fun root(open: Boolean = this.open): File = if (open) openRoot else privateRoot

  fun fileOf(file: SavedFile): File = File(File(root(file.open), file.folder), file.path)
  fun archiveOf(folder: String) = File(archives, "$folder.sqlite3")
  fun logOf(id: String) = File(logs, "$id.log")

  /** What `PageActivity` read for a run. It holds the site's cookies, so it goes as soon as the run ends. */
  fun browsedOf(id: String) = File(File(home, "browsed"), "$id.json")

  /** Pages read for a run that never came or is over. */
  fun dropBrowsed() {
    File(home, "browsed").listFiles()?.forEach { file ->
      if (job(file.nameWithoutExtension)?.status !in setOf("queued", "running", "stopping")) file.delete()
    }
  }

  override fun onCreate(db: SQLiteDatabase) {
    db.execSQL(
      """CREATE TABLE jobs (id TEXT PRIMARY KEY, folder TEXT NOT NULL, site TEXT NOT NULL, spec TEXT NOT NULL,
        steps TEXT NOT NULL, simulate INTEGER NOT NULL, status TEXT NOT NULL, step INTEGER NOT NULL DEFAULT 0,
        saved INTEGER NOT NULL DEFAULT 0, skipped INTEGER NOT NULL DEFAULT 0, failed INTEGER NOT NULL DEFAULT 0,
        createdAt INTEGER NOT NULL, startedAt INTEGER NOT NULL DEFAULT 0, endedAt INTEGER NOT NULL DEFAULT 0,
        reason TEXT, synced INTEGER NOT NULL DEFAULT 0, walk TEXT, walkKey TEXT)""",
    )
    // sent: 0 not yet, 1 on the PC, 2 the PC can't take it.
    db.execSQL(
      """CREATE TABLE files (folder TEXT NOT NULL, path TEXT NOT NULL, site TEXT NOT NULL, job TEXT NOT NULL, entry TEXT,
        size INTEGER NOT NULL, mtime INTEGER NOT NULL, width INTEGER, height INTEGER, seconds REAL,
        open INTEGER NOT NULL, sha256 TEXT, sent INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (folder, path))""",
    )
    db.execSQL("CREATE INDEX files_unsent ON files (job) WHERE sent = 0")
    db.execSQL("CREATE TABLE accounts (folder TEXT PRIMARY KEY, stamp TEXT NOT NULL, seeded TEXT, paused INTEGER NOT NULL, spec TEXT)")
    addWalks(db)
  }

  override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) {
    if (oldVersion < 2) {
      db.execSQL("ALTER TABLE jobs ADD COLUMN walk TEXT")
      db.execSQL("ALTER TABLE jobs ADD COLUMN walkKey TEXT")
      addWalks(db)
    }
  }

  /** How far each folder's downloads got. Apart from the jobs, which leave the history. */
  private fun addWalks(db: SQLiteDatabase) =
    db.execSQL("CREATE TABLE walks (folder TEXT NOT NULL, walkKey TEXT NOT NULL, walk TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (folder, walkKey))")

  // Jobs

  fun addJob(job: JSONObject) {
    val values = ContentValues().apply {
      put("id", job.getString("id"))
      put("folder", job.getString("folder"))
      put("site", job.getString("site"))
      put("spec", job.getJSONObject("spec").toString())
      put("steps", job.getJSONArray("steps").toString())
      put("simulate", if (job.optBoolean("simulate")) 1 else 0)
      put("status", "queued")
      put("createdAt", System.currentTimeMillis())
      job.optJSONObject("walk")?.let {
        put("walk", it.toString())
        put("walkKey", job.getString("walkKey"))
      }
    }
    writableDatabase.insertOrThrow("jobs", null, values)
    Changes.tell("jobs")
  }

  fun jobs(limit: Int = 300): List<Job> =
    readableDatabase.rawQuery("SELECT * FROM jobs ORDER BY createdAt DESC LIMIT $limit", null).all(::jobOf)

  fun job(id: String): Job? =
    readableDatabase.rawQuery("SELECT * FROM jobs WHERE id = ?", arrayOf(id)).all(::jobOf).firstOrNull()

  fun nextJob(): Job? =
    readableDatabase.rawQuery("SELECT * FROM jobs WHERE status = 'queued' ORDER BY createdAt LIMIT 1", null).all(::jobOf).firstOrNull()

  /** Ended runs the PC hasn't got in full, oldest first. */
  fun unsyncedJobs(): List<Job> = readableDatabase.rawQuery(
    "SELECT * FROM jobs WHERE synced = 0 AND status IN ('done', 'failed', 'stopped') ORDER BY createdAt",
    null,
  ).all(::jobOf)

  fun setJob(id: String, vararg values: Pair<String, Any?>) {
    writableDatabase.update("jobs", contentOf(values), "id = ?", arrayOf(id))
    Changes.tell("jobs")
  }

  /** How far a download got, for itself when it goes on, and for the next one of its account. */
  fun setWalk(job: Job, walk: String) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      db.update("jobs", contentOf(arrayOf("walk" to walk)), "id = ?", arrayOf(job.id))
      val values = contentOf(arrayOf("folder" to job.folder, "walkKey" to job.walkKey, "walk" to walk, "at" to System.currentTimeMillis()))
      db.insertWithOnConflict("walks", null, values, SQLiteDatabase.CONFLICT_REPLACE)
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
  }

  /** What the folder's downloads said of how far they got, the latest first. */
  fun walksJson(folder: String): String =
    readableDatabase.rawQuery("SELECT walk FROM walks WHERE folder = ? ORDER BY at DESC, rowid DESC", arrayOf(folder))
      .all { it.getString(0) }.joinToString(",", "[", "]")

  /** Only what nobody started on yet, so a stop and a start at once can't both win. */
  fun moveJob(id: String, from: String, vararg values: Pair<String, Any?>): Boolean {
    val moved = writableDatabase.update("jobs", contentOf(values), "id = ? AND status = ?", arrayOf(id, from)) == 1
    Changes.tell("jobs")
    return moved
  }

  /** A run the app was closed on goes on from where it was. Only before the first of this process starts. */
  fun requeueCutOff() {
    val hasCutOff = readableDatabase
      .rawQuery("SELECT 1 FROM jobs WHERE status IN ('running', 'stopping') LIMIT 1", null)
      .use { it.moveToFirst() }
    if (!hasCutOff) return
    writableDatabase.execSQL("UPDATE jobs SET status = 'queued' WHERE status = 'running'")
    writableDatabase.execSQL("UPDATE jobs SET status = 'stopped', endedAt = ${System.currentTimeMillis()} WHERE status = 'stopping'")
  }

  fun forgetJob(id: String): Boolean {
    // What it saved may still have to be told to the PC.
    val gone = writableDatabase.delete("jobs", "id = ? AND synced = 1 AND status IN ('done', 'failed', 'stopped')", arrayOf(id)) == 1
    if (gone) logOf(id).delete()
    Changes.tell("jobs")
    return gone
  }

  // Files

  fun addFile(file: SavedFile, width: Int?, height: Int?, seconds: Double?) {
    val values = contentOf(
      arrayOf(
        "folder" to file.folder, "path" to file.path, "site" to file.site, "job" to file.job, "entry" to file.entry, "size" to file.size,
        "mtime" to file.mtime, "width" to width, "height" to height, "seconds" to seconds, "open" to file.open, "sent" to 0,
      ),
    )
    writableDatabase.insertWithOnConflict("files", null, values, SQLiteDatabase.CONFLICT_REPLACE)
    Changes.tell("files")
  }

  fun hasFile(folder: String, path: String): Boolean =
    readableDatabase.rawQuery("SELECT 1 FROM files WHERE folder = ? AND path = ?", arrayOf(folder, path)).use { it.moveToFirst() }

  fun file(folder: String, path: String): SavedFile? =
    readableDatabase.rawQuery("SELECT * FROM files WHERE folder = ? AND path = ?", arrayOf(folder, path)).all(::fileOf).firstOrNull()

  fun unsentOf(job: String): List<SavedFile> =
    readableDatabase.rawQuery("SELECT * FROM files WHERE job = ? AND sent = 0 ORDER BY rowid", arrayOf(job)).all(::fileOf)

  fun allFiles(): List<SavedFile> = readableDatabase.rawQuery("SELECT * FROM files", null).all(::fileOf)

  fun setFile(file: SavedFile, vararg values: Pair<String, Any?>) {
    writableDatabase.update("files", contentOf(values), "folder = ? AND path = ?", arrayOf(file.folder, file.path))
    Changes.tell("files")
  }

  /** Deletes the phone's copy. The archive still knows the file, so no update brings it back. */
  fun deleteFile(file: SavedFile) {
    fileOf(file).delete()
    thumbOf(file).delete()
    writableDatabase.delete("files", "folder = ? AND path = ?", arrayOf(file.folder, file.path))
    Changes.tell("files")
  }

  /** The same file in another of the PC's folders. False, with nothing changed, when it isn't here or its place is taken. */
  fun moveToFolder(file: SavedFile, folder: String): Boolean {
    if (!FOLDER_NAME.matches(folder)) return false
    val moved = file.copy(folder = folder)
    val from = fileOf(file)
    val to = fileOf(moved)
    if (!from.exists() || to.exists() || hasFile(folder, file.path)) return false
    to.parentFile?.mkdirs()
    if (!from.renameTo(to)) return false
    thumbOf(file).renameTo(thumbOf(moved))
    setFile(file, "folder" to folder)
    return true
  }

  fun thumbOf(file: SavedFile) = File(thumbs, "${"${file.folder}/${file.path}".sha1()}.jpg")

  /** Forgets files that are gone: the phone's gallery app can delete those it was shown. */
  fun dropMissing() {
    for (file in allFiles()) if (!fileOf(file).exists()) deleteFile(file)
  }

  fun waiting(): Pair<Int, Long> =
    readableDatabase.rawQuery("SELECT COUNT(*), COALESCE(SUM(size), 0) FROM files WHERE sent = 0", null).use {
      it.moveToFirst()
      it.getInt(0) to it.getLong(1)
    }

  /** How many files there are, their size, and the size of those the PC has too. */
  fun totals(): Triple<Int, Long, Long> = readableDatabase.rawQuery(
    "SELECT COUNT(*), COALESCE(SUM(size), 0), COALESCE(SUM(CASE WHEN sent = 1 THEN size END), 0) FROM files",
    null,
  ).use {
    it.moveToFirst()
    Triple(it.getInt(0), it.getLong(1), it.getLong(2))
  }

  /** Every file, for the app's library. */
  fun filesJson(): String {
    val list = JSONArray()
    readableDatabase.rawQuery("SELECT * FROM files ORDER BY folder, path", null).use { row ->
      while (row.moveToNext()) {
        val file = fileOf(row)
        val item = JSONObject()
          .put("folder", file.folder)
          .put("path", file.path)
          .put("site", file.site)
          .put("size", file.size)
          .put("mtime", file.mtime)
          .put("uri", fileOf(file).toURI().toString().replaceFirst("file:/", "file:///"))
          .put("sent", file.sent)
        for (name in listOf("width", "height")) row.number(name)?.let { item.put(name, it.toInt()) }
        row.number("seconds")?.let { item.put("seconds", it) }
        // No width means the phone couldn't read the picture, so there is no small one of it either.
        if (row.number("width") != null) item.put("thumb", thumbOf(file).toURI().toString().replaceFirst("file:/", "file:///"))
        list.put(item)
      }
    }
    return list.toString()
  }

  // The PC's accounts

  fun setAccounts(accounts: JSONArray) {
    val db = writableDatabase
    db.beginTransaction()
    try {
      val seeded = db.rawQuery("SELECT folder, seeded FROM accounts", null).all { it.getString(0) to it.getString(1) }.toMap()
      db.delete("accounts", null, null)
      for (index in 0 until accounts.length()) {
        val account = accounts.getJSONObject(index)
        val folder = account.getString("folder")
        val values = arrayOf<Pair<String, Any?>>(
          "folder" to folder, "stamp" to account.getString("stamp"), "seeded" to seeded[folder],
          "paused" to account.optBoolean("paused"), "spec" to account.optJSONObject("spec")?.toString(),
        )
        db.insertOrThrow("accounts", null, contentOf(values))
      }
      db.setTransactionSuccessful()
    } finally {
      db.endTransaction()
    }
    Changes.tell("accounts")
  }

  /** Accounts whose archive on the PC changed since it was last read, as folder to stamp. */
  fun unseeded(): List<Pair<String, String>> =
    readableDatabase.rawQuery("SELECT folder, stamp FROM accounts WHERE seeded IS NOT stamp", null).all { it.getString(0) to it.getString(1) }

  fun setSeeded(folder: String, stamp: String) {
    writableDatabase.update("accounts", contentOf(arrayOf("seeded" to stamp)), "folder = ?", arrayOf(folder))
  }

  fun accountsJson(): String {
    val list = JSONArray()
    readableDatabase.rawQuery("SELECT * FROM accounts ORDER BY folder", null).use { row ->
      while (row.moveToNext()) {
        val spec = row.text("spec")
        list.put(
          JSONObject()
            .put("folder", row.text("folder"))
            .put("stamp", row.text("stamp"))
            .put("paused", row.number("paused") == 1.0)
            .put("spec", if (spec == null) JSONObject.NULL else JSONObject(spec)),
        )
      }
    }
    return list.toString()
  }

  /** Adds what the PC's archive holds to the phone's own, so nothing the PC has is downloaded again. */
  fun seedArchive(folder: String, entries: Sequence<String>) {
    // The flag keeps Android from adding a table of its own to gallery-dl's file.
    val flags = SQLiteDatabase.CREATE_IF_NECESSARY or SQLiteDatabase.NO_LOCALIZED_COLLATORS
    SQLiteDatabase.openDatabase(archiveOf(folder).path, null, flags).use { db ->
      db.beginTransaction()
      try {
        db.execSQL("CREATE TABLE IF NOT EXISTS archive (entry TEXT PRIMARY KEY) WITHOUT ROWID")
        db.compileStatement("INSERT OR IGNORE INTO archive (entry) VALUES (?)").use { insert ->
          for (entry in entries) {
            if (entry.isEmpty()) continue
            insert.bindString(1, entry)
            insert.executeInsert()
          }
        }
        db.setTransactionSuccessful()
      } finally {
        db.endTransaction()
      }
    }
  }

  /** All the phone's archive of a folder holds, one entry a line. */
  fun archiveLines(folder: String): String {
    val file = archiveOf(folder)
    if (!FOLDER_NAME.matches(folder) || !file.exists()) return ""
    val flags = SQLiteDatabase.OPEN_READONLY or SQLiteDatabase.NO_LOCALIZED_COLLATORS
    return SQLiteDatabase.openDatabase(file.path, null, flags).use { db ->
      db.rawQuery("SELECT entry FROM archive", null).all { it.getString(0) }.joinToString("\n")
    }
  }

  private fun jobOf(row: Cursor): Job {
    val steps = JSONArray(row.text("steps"))
    return Job(
      id = row.text("id")!!,
      folder = row.text("folder")!!,
      site = row.text("site")!!,
      spec = row.text("spec")!!,
      steps = (0 until steps.length()).map { index -> steps.getJSONArray(index).let { argv -> (0 until argv.length()).map(argv::getString) } },
      simulate = row.number("simulate") == 1.0,
      status = row.text("status")!!,
      step = row.number("step")!!.toInt(),
      saved = row.number("saved")!!.toInt(),
      skipped = row.number("skipped")!!.toInt(),
      failed = row.number("failed")!!.toInt(),
      createdAt = row.long("createdAt"),
      startedAt = row.long("startedAt"),
      endedAt = row.long("endedAt"),
      reason = row.text("reason"),
      synced = row.number("synced") == 1.0,
      walk = row.text("walk"),
      walkKey = row.text("walkKey"),
    )
  }

  private fun fileOf(row: Cursor) = SavedFile(
    folder = row.text("folder")!!,
    path = row.text("path")!!,
    site = row.text("site")!!,
    job = row.text("job")!!,
    entry = row.text("entry"),
    size = row.long("size"),
    mtime = row.long("mtime"),
    open = row.number("open") == 1.0,
    sha256 = row.text("sha256"),
    sent = row.number("sent")!!.toInt(),
  )

  companion object {
    private fun homeDir(context: Context) = File(context.applicationContext.noBackupFilesDir, "phone")
    private fun home(context: Context) = homeDir(context).apply { mkdirs() }

    /** False before the phone has ever downloaded or synced anything, so startup needn't open or create SQLite. */
    fun hasDatabase(context: Context): Boolean = instance != null || File(homeDir(context), "phone.db").exists()

    @Volatile private var instance: Store? = null

    fun of(context: Context): Store = instance ?: synchronized(this) {
      instance ?: Store(context.applicationContext).also {
        it.requeueCutOff()
        instance = it
      }
    }
  }
}

private fun contentOf(values: Array<out Pair<String, Any?>>) = ContentValues().apply {
  for ((name, value) in values) when (value) {
    null -> putNull(name)
    is String -> put(name, value)
    is Int -> put(name, value)
    is Long -> put(name, value)
    is Double -> put(name, value)
    is Boolean -> put(name, if (value) 1 else 0)
    else -> throw IllegalArgumentException(name)
  }
}

private fun <T> Cursor.all(read: (Cursor) -> T): List<T> = use { row ->
  buildList { while (row.moveToNext()) add(read(row)) }
}

private fun Cursor.text(name: String): String? = getColumnIndexOrThrow(name).let { if (isNull(it)) null else getString(it) }
private fun Cursor.long(name: String): Long = getLong(getColumnIndexOrThrow(name))
private fun Cursor.number(name: String): Double? = getColumnIndexOrThrow(name).let { if (isNull(it)) null else getDouble(it) }

fun String.sha1(): String =
  java.security.MessageDigest.getInstance("SHA-1").digest(toByteArray()).joinToString("") { "%02x".format(it) }
