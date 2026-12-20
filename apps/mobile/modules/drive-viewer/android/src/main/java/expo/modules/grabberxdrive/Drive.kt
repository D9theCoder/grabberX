package expo.modules.grabberxdrive

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/** Everything this app knows of the user's Google Drive, shared by the JavaScript side and the players. */
class Drive private constructor(private val context: Context) {
  val vault = Vault(context)
  @Volatile private var apiReady = false
  /** Built lazily so checking whether a grant exists at startup doesn't initialize OkHttp. */
  val api: DriveApi by lazy {
    apiReady = true
    DriveApi(vault::grant)
  }
  val isApiExpired: Boolean get() = apiReady && api.expired
  private val pieces = Pieces(48, budget = 64L * 1024 * 1024)
  /** Pieces of files being copied to keep on the phone, apart so a copy doesn't push a playing video's pieces out. */
  private val copyPieces = Pieces(24)
  private val room = context.getSharedPreferences("grabberx.drive-room", Context.MODE_PRIVATE)
  private val store = PieceStore(File(context.cacheDir, "drive-pieces")) { limitOf(Room.FILES) }
  private val thumbs get() = File(context.cacheDir, "drive-thumbs")
  private val making = Once<File>()
  private val ahead by lazy { AheadQueue<Uri>(AHEAD_THREADS) { thumbnail(it, Priority.AHEAD) } }
  private val written = java.util.concurrent.atomic.AtomicInteger()
  /** The listing, opened, the next pages of it fetched while JavaScript is still reading the last one. */
  private val pages by lazy {
    PagesAhead<JSONObject>(PAGES_AHEAD, { page -> page.optString("nextPageToken").ifEmpty { null } }) { token ->
      val grant = allowed()
      api.list(token).also { page -> page.optJSONArray("files")?.let { openItems(it, grant) { files, at -> files.getJSONObject(at) } } }
    }
  }

  private fun allowed(): Grant = vault.grant() ?: throw IOException("This phone may not read Google Drive.")

  /** A page of the listing with each encrypted item's record opened. What can't be opened is marked `locked`. */
  fun list(pageToken: String?): JSONObject {
    allowed()
    return pages.get(pageToken)
  }

  /** Where Drive's list of changes starts now, to be read from on the next look. */
  fun startToken(): String {
    allowed()
    return api.startPageToken()
  }

  /** A page of what changed since `pageToken`, each changed item opened as `list` opens it. */
  fun changes(pageToken: String): JSONObject {
    val grant = allowed()
    val page = api.changes(pageToken)
    page.optJSONArray("changes")?.let { openItems(it, grant) { changes, at -> changes.getJSONObject(at).optJSONObject("file") } }
    return page
  }

  /** Opens a page's items on every core: each is an object of its own, so no two threads touch the same one. */
  private fun openItems(list: JSONArray, grant: Grant, itemAt: (JSONArray, Int) -> JSONObject?) =
    Cores.split(list.length(), ITEMS_A_CORE) { part -> for (index in part) itemAt(list, index)?.let { openItem(it, grant) } }

  private fun openItem(file: JSONObject, grant: Grant) {
    val properties = file.optJSONObject("appProperties") ?: return
    if (properties.optString("gbx") != "1") return
    val kind = if (file.optString("mimeType") == FOLDER) "folder" else "file"
    val record = runCatching {
      val sealed = StringBuilder()
      var part = 0
      while (true) sealed.append(properties.remove("gbxMeta${part++}") ?: break)
      JSONObject(openRecord(grant.key(properties.getString("gbxKey"))!!, properties.getString("gbxSalt").fromUrlBase64(), kind, sealed.toString().fromUrlBase64()))
    }.getOrNull()
    if (record == null) file.put("locked", true) else file.put("record", record)
  }

  /** The file an address of `DriveProvider` names: its id in the path, and what is needed to open it in the query. */
  fun reader(uri: Uri): DriveReader {
    val grant = allowed()
    val size = uri.getQueryParameter("s")?.toLongOrNull() ?: throw IOException("No size in the address.")
    val photo = uri.lastPathSegment?.substringAfterLast('.', "")?.lowercase() in PHOTOS
    // `c=1`: a copy made to keep the whole file on the phone, which has its own place and needs none in the cache.
    val copying = uri.getQueryParameter("c") == "1"
    return DriveReader(uri.pathSegments[1], size, sealedOf(uri, size, grant), if (copying) copyPieces else pieces, store, whole = photo, saveToStore = !copying) { id, range -> api.bytes(id, range) }
  }

  private fun sealedOf(uri: Uri, size: Long, grant: Grant): SealedFile? {
    val keyId = uri.getQueryParameter("k") ?: return null
    val secret = grant.key(keyId) ?: throw IOException("This phone doesn't have the key to this file.")
    val keyBytes = keyId.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    return SealedFile(secret, keyBytes, uri.getQueryParameter("r")!!.fromUrlBase64(), size, uri.getQueryParameter("b")!!.toInt(), uri.getQueryParameter("t")!!.toInt())
  }

  /**
   * The file's small picture, kept in the app's cache once it was fetched. A picture shown is marked as just used, so
   * the ones looked at most are the last to go.
   */
  fun thumbnail(uri: Uri, priority: Priority = Priority.SHOW): File {
    val grant = allowed()
    val fileId = uri.pathSegments[1]
    val name = cacheName(fileId)
    val file = File(thumbs, name)
    // One question to the disk says both whether it is here and how long ago it was used.
    val usedAt = file.lastModified()
    if (usedAt > 0) {
      if (priority != Priority.AHEAD) noteUsed(file, usedAt)
      return file
    }
    return making.get(name) { fetchThumbnail(uri, fileId, file, grant, priority) }
  }

  /** Fetches what is shown next, in this order, in place of what was asked for before. Only previews of this provider. */
  fun prefetch(uris: List<String>) {
    allowed()
    ahead.replace(uris.mapNotNull { text -> Uri.parse(text).takeIf { it.pathSegments.size >= 2 && it.pathSegments[0] == "thumb" } })
  }

  private fun fetchThumbnail(uri: Uri, fileId: String, file: File, grant: Grant, priority: Priority): File {
    if (file.exists()) return file
    val sealed = sealedOf(uri, uri.getQueryParameter("s")?.toLongOrNull() ?: 0, grant)
    if (sealed != null && sealed.thumbRange.isEmpty()) throw FileNotFoundException("No preview.")
    val bytes = if (sealed != null) sealed.openThumbnail(api.bytes(fileId, sealed.thumbRange, priority)) else api.preview(fileId, priority) ?: throw FileNotFoundException("No preview.")
    thumbs.mkdirs()
    val temp = File.createTempFile("thumb", ".part", thumbs)
    temp.writeBytes(bytes)
    // The access may have been taken back while Google was answering.
    if (vault.grant() == null || !temp.renameTo(file)) {
      temp.delete()
      throw IOException("Couldn't keep the preview.")
    }
    // Kept under the limit as it fills, not only when Drive is listed again.
    if (written.incrementAndGet() % PRUNE_EVERY == 0) prune()
    return file
  }

  /** Keeps the small pictures and the kept pieces of files under their limits, the longest unused first out. */
  fun prune() {
    store.prune()
    pruneFolder(thumbs, limitOf(Room.THUMBS))
  }

  /** The two things kept in the app's cache, each with a limit and a Clear of its own. */
  enum class Room(val key: String, val limit: Long) {
    /** Pieces of opened photos and videos, still encrypted. */
    FILES("files", 600L * 1024 * 1024),
    /** Room for a whole album's previews fetched ahead (`use-drive-ahead.ts` asks for up to 15,000, about 400 MB). */
    THUMBS("thumbs", 512L * 1024 * 1024),
  }

  fun limitOf(kind: Room): Long = room.getLong(kind.key, kind.limit)

  fun setLimit(kind: Room, bytes: Long) {
    room.edit().putLong(kind.key, bytes.coerceAtLeast(MIN_LIMIT)).apply()
    prune()
  }

  fun bytesOf(kind: Room): Long = if (kind == Room.FILES) store.bytes() else bytesIn(thumbs)

  /** Deletes what was only fetched to be quick. The access to Drive, and Drive itself, aren't touched. */
  fun empty(kind: Room) {
    if (kind == Room.THUMBS) return emptyFolder(thumbs)
    pieces.clear()
    store.empty()
  }

  /** `everything` on unpairing: this phone's key pair goes too. */
  fun forget(everything: Boolean) {
    if (everything) vault.wipe() else vault.dropGrant()
    ahead.clear()
    pages.clear()
    if (apiReady) api.forget()
    pieces.clear()
    copyPieces.clear()
    store.clear()
    thumbs.deleteRecursively()
  }

  companion object {
    private const val FOLDER = "application/vnd.google-apps.folder"
    private const val MIN_LIMIT = 128L * 1024 * 1024
    private const val PRUNE_EVERY = 64
    /** Read whole by the image viewer, so fetched in one request. */
    private val PHOTOS = setOf("jpg", "jpeg", "png", "webp", "gif", "bmp", "heic", "heif", "avif")
    /** Previews fetched ahead at once; the lanes keep them from crowding what is on screen. */
    private const val AHEAD_THREADS = 12
    /** Pages of the listing fetched while the one before is read. */
    private const val PAGES_AHEAD = 2
    /** Opening fewer records than this isn't worth another core. */
    private const val ITEMS_A_CORE = 50

    @Volatile
    private var one: Drive? = null

    fun of(context: Context): Drive = one ?: synchronized(this) { one ?: Drive(context.applicationContext).also { one = it } }
  }
}

private fun String.fromUrlBase64(): ByteArray = Base64.getUrlDecoder().decode(this)
