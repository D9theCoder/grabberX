package expo.modules.grabberxsmooth

import java.io.File
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import kotlin.concurrent.thread

/** Where one of the PC's saved smooth copies is read from: its address, the headers that sign the phone in, and its key. */
class CopyOrigin(val url: String, val headers: Map<String, String>, val key: String)

/** How big a copy is and what the PC calls this version of it, so a copy made again under the same key isn't mixed up. */
class CopyIdentity(val size: Long, val tag: String) {
  override fun toString() = "$size:$tag"

  companion object {
    fun parse(text: String): CopyIdentity? = text.substringBefore(':').toLongOrNull()?.let { CopyIdentity(it, text.substringAfter(':', "")) }
  }
}

/** Why a copy can't be kept whole: the ones already kept leave it no room. */
class CopyTooBigException : IOException("There is no room for this video. Remove a cached one, or raise the limit under Settings, Motion.")

/** The PC's copy changed while it was read: its size or version isn't the one the read began with. */
class CopyChangedException : IOException("The PC's copy changed while it was read.")

/**
 * Pieces of the PC's smooth copies kept on this phone, apart from the video cache of the originals, so a smooth copy
 * never pushes an original out (or the other way round). Each copy has a folder named after its key, holding its
 * version and its pieces as files. The longest unused pieces go first once the whole holds more than `limit` bytes.
 *
 * A copy the person asked to have here is pinned: it never goes by itself, and its key is written down, as the folder's
 * name doesn't give it back.
 *
 * A copy kept whole because it was played (`markPlayed`) is apart from both: it counts toward neither the limit nor the
 * room above, only toward its own limit (`prunePlayed`), where the one played longest ago goes first. Pinning it makes it
 * a pinned copy, so a copy kept on purpose never goes with the played ones.
 */
class CopyStore(private val dir: File, private val limit: () -> Long) {
  private val written = AtomicInteger()
  /** How often each key was dropped, and all of them cleared, so a piece asked for before that isn't kept after it. */
  private val drops = ConcurrentHashMap<String, Int>()
  private val clears = AtomicInteger()
  /** Clears of everything but the played copies, which a copy kept as played doesn't see (`clear(keepPlayed)`). */
  private val otherClears = AtomicInteger()
  /** The played copies' own Clears, which a copy being taken in (`adopt`) heeds. */
  private val playedClears = AtomicInteger()
  /** What the pinned copies take, until the next one is pinned or let go. */
  @Volatile private var pinnedBytes: Long? = null

  /**
   * Changes whenever `key`'s pieces are thrown away by choice. Taken before a fetch and given to `put`, after the copy is
   * pinned or marked as played, as a clear that leaves the played copies counts only for the others.
   */
  fun dropsOf(key: String): Int = clears.get() + (drops[key] ?: 0) + (if (played(key)) 0 else otherClears.get())

  /** What is left for copies that are neither pinned nor kept as played, which is never less than `STREAM_SHARE` of the limit. */
  fun room(): Long {
    val pinned = pinnedBytes ?: pinnedKeys().sumOf { identityOf(it)?.size ?: 0L }.also { pinnedBytes = it }
    return (limit() - pinned).coerceAtLeast(limit() / STREAM_SHARE)
  }

  /**
   * Once, before anything is read: takes away what the app left half done when it was killed. A copy pinned but not whole
   * would hold its room for good, and pieces without a version belong to nothing.
   */
  @Synchronized
  fun tidy(pieceBytes: Long) {
    staging().deleteRecursively()
    for (folder in dir.listFiles().orEmpty()) {
      if (!File(folder, ID_FILE).exists()) {
        folder.deleteRecursively()
        continue
      }
      folder.listFiles()?.filter { it.name.endsWith(PART_SUFFIX) }?.forEach { it.delete() }
    }
    for (key in pinnedKeys()) if (identityOf(key)?.let { complete(key, it, pieceBytes) } != true) unpin(key)
    // A played copy left half fetched goes back among the others, which the limit trims as usual.
    for (key in playedKeys()) if (identityOf(key)?.let { complete(key, it, pieceBytes) } != true) unmarkPlayed(key)
  }

  /** Makes the folder of `key` hold `identity`'s pieces: an older version's are thrown away. */
  @Synchronized
  fun claim(key: String, identity: CopyIdentity) {
    val folder = folderOf(key)
    val marker = File(folder, ID_FILE)
    val kept = runCatching { marker.readText() }.getOrNull()
    if (kept == identity.toString()) return
    folder.deleteRecursively()
    folder.mkdirs()
    marker.writeText(identity.toString())
  }

  /** The version whose pieces are here, when any are. */
  fun identityOf(key: String): CopyIdentity? =
    runCatching { File(folderOf(key), ID_FILE).readText() }.getOrNull()?.let(CopyIdentity::parse)

  /** Whether every piece of `identity` is here. */
  fun complete(key: String, identity: CopyIdentity, pieceBytes: Long): Boolean {
    var start = 0L
    while (start < identity.size) {
      if (!has(key, start / pieceBytes, minOf(pieceBytes, identity.size - start))) return false
      start += pieceBytes
    }
    return true
  }

  fun pinned(key: String): Boolean = File(folderOf(key), PIN_FILE).exists()

  /**
   * Holds on to `key`'s copy of `bytes`, unless what is pinned already leaves no room for it under the limit. A part of
   * the limit is never pinned, or the copies played without being kept would have nowhere to go.
   */
  @Synchronized
  fun pin(key: String, bytes: Long) {
    if (pinned(key)) return
    val others = pinnedKeys().sumOf { identityOf(it)?.size ?: 0L }
    if (others + bytes > limit() - limit() / STREAM_SHARE) throw CopyTooBigException()
    File(folderOf(key), PIN_FILE).writeText(key)
    // Kept on purpose now, which outranks having been played: the played ones' limit no longer reaches it.
    File(folderOf(key), PLAYED_FILE).delete()
    pinnedBytes = null
  }

  @Synchronized
  fun unpin(key: String) {
    File(folderOf(key), PIN_FILE).delete()
    pinnedBytes = null
  }

  /** Whether `key`'s copy is kept because it was played, and not pinned. */
  fun played(key: String): Boolean = File(folderOf(key), PLAYED_FILE).exists() && !pinned(key)

  /**
   * Keeps `key`'s copy apart from the others because it was played, unless it is pinned, which already keeps it. Its
   * folder must hold its version already (`claim`). False when it is pinned.
   */
  @Synchronized
  fun markPlayed(key: String): Boolean {
    if (pinned(key)) return false
    val marker = File(folderOf(key), PLAYED_FILE)
    if (!marker.exists()) marker.writeText(key)
    marker.setLastModified(System.currentTimeMillis())
    return true
  }

  @Synchronized
  fun unmarkPlayed(key: String) {
    File(folderOf(key), PLAYED_FILE).delete()
  }

  /** Marks a played copy as just played, so it is among the last of them to go. */
  fun touchPlayed(key: String) {
    File(folderOf(key), PLAYED_FILE).takeIf { it.exists() }?.setLastModified(System.currentTimeMillis())
  }

  /** The keys of the copies kept as played, whether or not all of each is here yet. Never a pinned one. */
  fun playedKeys(): List<String> =
    dir.listFiles()?.filter { !File(it, PIN_FILE).exists() }?.mapNotNull { folder -> runCatching { File(folder, PLAYED_FILE).readText() }.getOrNull() }.orEmpty()

  /** What the copies kept as played take. */
  fun playedSize(): Long = playedKeys().sumOf(::bytesOf)

  /**
   * Down to `most` bytes of played copies, the one played longest ago first, never `spare` (the one being kept now).
   * Pinned copies aren't played ones, so they never go here. Answers the keys that went.
   */
  @Synchronized
  fun prunePlayed(most: Long, spare: String? = null): List<String> {
    val held = playedKeys().map { key -> Triple(key, bytesOf(key), File(folderOf(key), PLAYED_FILE).lastModified()) }
    var total = held.sumOf { it.second }
    val gone = mutableListOf<String>()
    for ((key, bytes) in held.sortedBy { it.third }) {
      if (total <= most) break
      if (key == spare) continue
      drop(key)
      total -= bytes
      gone += key
    }
    return gone
  }

  /** Every played copy, for their own Clear. Pinned copies and the others stay. */
  @Synchronized
  fun dropPlayed() {
    playedClears.incrementAndGet()
    playedKeys().forEach(::drop)
  }

  /** The keys of the pinned copies, whether or not all of each is here yet. */
  fun pinnedKeys(): List<String> =
    dir.listFiles()?.mapNotNull { folder -> runCatching { File(folder, PIN_FILE).readText() }.getOrNull() }.orEmpty()

  /** The bytes of `key`'s pieces that are here. */
  fun bytesOf(key: String): Long = folderOf(key).listFiles()?.filter { it.name.toLongOrNull() != null }?.sumOf { it.length() } ?: 0L

  /** What the copies kept by choice take, which no limit removes. */
  fun pinnedSize(): Long = pinnedKeys().sumOf(::bytesOf)

  @Synchronized
  fun drop(key: String) {
    drops.merge(key, 1, Int::plus)
    folderOf(key).deleteRecursively()
    pinnedBytes = null
  }

  /**
   * Takes in `file`, a smooth copy this phone made itself, as `key`'s copy kept because it was played: split into pieces
   * like the PC's, so it plays, counts, trims and clears the same way. Whatever `key` held is replaced, unless it is
   * pinned, which is kept as it is: false then. `file` is used up either way.
   */
  fun adopt(key: String, file: File, tag: String, pieceBytes: Long): Boolean {
    // A Clear meanwhile, of everything or of the played copies, takes this one too.
    val cleared = { clears.get() + playedClears.get() }
    val before = cleared()
    val identity = CopyIdentity(file.length(), tag)
    // Written beside the folders, so a copy half taken in when the app is killed is no copy at all.
    val staging = staging()
    try {
      synchronized(this) { if (pinned(key)) return false }
      staging.deleteRecursively()
      staging.mkdirs()
      file.inputStream().use { input ->
        val buffer = ByteArray(EXPORT_BUFFER)
        var index = 0L
        var left = identity.size
        while (left > 0) {
          File(staging, index.toString()).outputStream().use { out ->
            var piece = minOf(pieceBytes, left)
            left -= piece
            while (piece > 0) {
              val got = input.read(buffer, 0, minOf(buffer.size.toLong(), piece).toInt())
              if (got < 0) throw IOException("The smooth copy ended early.")
              out.write(buffer, 0, got)
              piece -= got
            }
          }
          index += 1
        }
      }
      File(staging, ID_FILE).writeText(identity.toString())
      File(staging, PLAYED_FILE).writeText(key)
      synchronized(this) {
        if (pinned(key) || cleared() != before) return false
        val folder = folderOf(key)
        drop(key)
        dir.mkdirs()
        if (!staging.renameTo(folder)) throw IOException("The smooth copy couldn't be kept.")
      }
      return true
    } finally {
      staging.deleteRecursively()
      file.delete()
    }
  }

  /** Joins the pieces of a complete copy into `target`. */
  fun export(key: String, identity: CopyIdentity, pieceBytes: Long, target: File) {
    target.outputStream().use { out ->
      var start = 0L
      while (start < identity.size) {
        pieceOf(key, start / pieceBytes).inputStream().use { it.copyTo(out, EXPORT_BUFFER) }
        start += pieceBytes
      }
    }
    if (target.length() != identity.size) {
      target.delete()
      throw IOException("The cached video isn't whole.")
    }
  }

  /** Whether piece `index` of `key` is here whole, at `length` bytes. */
  fun has(key: String, index: Long, length: Long): Boolean = pieceOf(key, index).length() == length

  /** Copies `count` bytes from `from` within the piece into `target`, or answers -1 when the piece isn't here. */
  fun read(key: String, index: Long, from: Long, count: Int, target: ByteArray, at: Int): Int {
    val file = pieceOf(key, index)
    return try {
      RandomAccessFile(file, "r").use { piece ->
        piece.seek(from)
        var done = 0
        while (done < count) {
          val got = piece.read(target, at + done, count - done)
          if (got < 0) break
          done += got
        }
        done
      }
    } catch (_: IOException) {
      -1
    }
  }

  /** Marks a piece as just used, so it is among the last to go. */
  fun touch(key: String, index: Long) {
    pieceOf(key, index).setLastModified(System.currentTimeMillis())
  }

  /**
   * Keeps piece `index` of `key`'s copy `known`, unless the copy was dropped since `drops` (`dropsOf`) was read or its
   * folder holds another version by now: a fetch that ends late must not bring either back.
   */
  fun put(key: String, known: CopyIdentity, index: Long, bytes: ByteArray, drops: Int, keep: (File) -> Boolean) {
    try {
      val temp = synchronized(this) {
        if (dropsOf(key) != drops) return
        // Pruning may have taken the folder of a copy none of whose pieces were left.
        val held = identityOf(key)
        if (held == null) claim(key, known) else if (held.toString() != known.toString()) return
        File.createTempFile("piece", PART_SUFFIX, folderOf(key))
      }
      // The long part goes without the lock: several pieces arrive at once.
      val wrote = runCatching { temp.writeBytes(bytes) }.isSuccess
      synchronized(this) {
        val current = wrote && dropsOf(key) == drops && identityOf(key)?.toString() == known.toString()
        if (!current || !temp.renameTo(pieceOf(key, index))) temp.delete()
      }
    } catch (_: IOException) {
      // Only a copy: the piece is fetched again next time.
      return
    }
    if (written.incrementAndGet() % PRUNE_EVERY == 0) prune(keep)
  }

  /** Whether `folder` holds a copy kept as played, which the limit and the room leave out. */
  private fun isPlayed(folder: File) = File(folder, PLAYED_FILE).exists() && !File(folder, PIN_FILE).exists()

  /** The bytes held under the limit, pieces and markers alike: all but the copies kept as played, which have their own. */
  fun bytes(): Long = dir.listFiles().orEmpty().filter { !isPlayed(it) }.sumOf { folder -> folder.walkTopDown().filter { it.isFile }.sumOf { it.length() } }

  /** Down to the limit, the longest unused pieces first, except pinned copies', played ones' and those `keep` holds on to. */
  @Synchronized
  fun prune(keep: (File) -> Boolean = { false }) {
    val (held, loose) = dir.listFiles().orEmpty().filter { !isPlayed(it) }.partition { File(it, PIN_FILE).exists() }
    val pieces = loose.flatMap { folder -> folder.listFiles()?.filter { it.name != ID_FILE }.orEmpty() }
    var total = pieces.sumOf { it.length() } + held.sumOf { folder -> folder.listFiles()?.sumOf { it.length() } ?: 0L }
    val most = limit()
    if (total <= most) return
    for (piece in pieces.sortedBy { it.lastModified() }) {
      if (total <= most) break
      if (keep(piece)) continue
      total -= piece.length()
      piece.delete()
    }
    // A folder with nothing but its marker left is no use.
    dir.listFiles()?.forEach { folder -> if (folder.listFiles()?.all { it.name == ID_FILE } == true) folder.deleteRecursively() }
  }

  /**
   * Everything, or with `keepPlayed` everything but the copies kept as played, which have a Clear of their own. A copy
   * being cached on purpose when this runs stops keeping what it fetches, and is fetched again the next time; one being
   * kept as played goes on.
   */
  @Synchronized
  fun clear(keepPlayed: Boolean = false) {
    if (keepPlayed) {
      // A played copy being fetched whole goes on: only the others' pieces in flight are refused.
      otherClears.incrementAndGet()
      dir.listFiles()?.filter { !isPlayed(it) }?.forEach { it.deleteRecursively() }
    } else {
      clears.incrementAndGet()
      dir.deleteRecursively()
    }
    pinnedBytes = null
  }

  fun pieceOf(key: String, index: Long) = File(folderOf(key), index.toString())

  private fun staging() = File(dir.absoluteFile.parentFile, "${dir.name}-adopting")

  fun folderOf(key: String) = File(dir, MessageDigest.getInstance("SHA-1").digest(key.toByteArray()).joinToString("") { "%02x".format(it) })

  companion object {
    private const val ID_FILE = "id"
    private const val PIN_FILE = "pin"
    private const val PLAYED_FILE = "played"
    private const val PART_SUFFIX = ".part"
    /** One part in this many of the limit is never pinned. */
    private const val STREAM_SHARE = 4
    private const val PRUNE_EVERY = 4
    private const val EXPORT_BUFFER = 1024 * 1024
  }
}

/** The two requests a copy needs from the PC. Apart from the reading so the reading can be tested. */
interface CopyNetwork {
  fun identify(origin: CopyOrigin): CopyIdentity

  /** Exactly the bytes of `range`, refused with CopyChangedException when the copy isn't `identity` any more. */
  fun bytes(origin: CopyOrigin, range: LongRange, identity: CopyIdentity): ByteArray
}

/** The PC's file route, which answers byte ranges and names its version in an ETag (a PC from before that names none). */
object PcCopyNetwork : CopyNetwork {
  override fun identify(origin: CopyOrigin): CopyIdentity {
    // One byte says the whole size in the answer's range, on any version of the PC.
    val connection = open(origin, 0L..0L)
    try {
      val status = connection.responseCode
      if (status != 206 && status != 200) throw IOException("The PC answered $status.")
      val size = connection.getHeaderField("Content-Range")?.substringAfterLast('/')?.toLongOrNull()
        ?: connection.getHeaderField("Content-Length")?.toLongOrNull()?.takeIf { status == 200 }
        ?: throw IOException("The PC didn't say how big the copy is.")
      return CopyIdentity(size, connection.getHeaderField("ETag").orEmpty())
    } finally {
      connection.disconnect()
    }
  }

  override fun bytes(origin: CopyOrigin, range: LongRange, identity: CopyIdentity): ByteArray {
    val connection = open(origin, range)
    try {
      val status = connection.responseCode
      if (status == 416 || status == 404) throw CopyChangedException()
      if (status != 206) throw IOException("The PC answered $status.")
      val total = connection.getHeaderField("Content-Range")?.substringAfterLast('/')?.toLongOrNull()
      val tag = connection.getHeaderField("ETag").orEmpty()
      if (total != identity.size || tag != identity.tag) throw CopyChangedException()
      val wanted = (range.last - range.first + 1).toInt()
      val bytes = ByteArray(wanted)
      connection.inputStream.use { input ->
        var done = 0
        while (done < wanted) {
          val got = input.read(bytes, done, wanted - done)
          if (got < 0) throw IOException("The PC sent $done of $wanted bytes.")
          done += got
        }
      }
      return bytes
    } finally {
      connection.disconnect()
    }
  }

  private fun open(origin: CopyOrigin, range: LongRange) = (URL(origin.url).openConnection() as HttpURLConnection).apply {
    connectTimeout = CONNECT_MS
    readTimeout = READ_MS
    instanceFollowRedirects = false
    for ((name, value) in origin.headers) setRequestProperty(name, value)
    // A compressed answer has no byte ranges.
    setRequestProperty("Accept-Encoding", "identity")
    setRequestProperty("Range", "bytes=${range.first}-${range.last}")
  }

  private const val CONNECT_MS = 4_000
  private const val READ_MS = 20_000
}

/**
 * One saved copy as the player reads it. Whatever it reads comes from the phone's own pieces, which are fetched from
 * the PC as they are needed, and well ahead of where it reads: several at once, as fast as the network goes, and as far
 * as `ahead()` bytes, so a heavy copy keeps ahead of the picture and is kept for the next time it plays.
 *
 * The player opens a copy again on every jump, so a session outlives each opening: it stops fetching ahead only a while
 * after the last one is let go.
 */
class CopySession(
  @Volatile var origin: CopyOrigin,
  private val store: CopyStore,
  private val network: CopyNetwork,
  private val ahead: () -> Long,
  private val threads: Int = AHEAD_THREADS,
  private val pieceBytes: Long = PIECE_BYTES,
  private val graceMs: Long = GRACE_MS,
  /** How long the PC's word on which version it has is trusted when playing starts afresh. */
  private val freshMs: Long = FRESH_MS,
  /** Pieces that pruning must leave, which by default are only this session's next ones. */
  keep: ((File) -> Boolean)? = null,
) {
  private val keep: (File) -> Boolean = keep ?: ::holds
  private val lock = Object()
  private val fetching = ConcurrentHashMap<Long, FutureTask<Unit>>()
  @Volatile private var identity: CopyIdentity? = null
  @Volatile private var identifiedAt = 0L
  @Volatile private var broken: IOException? = null
  /** Set when the phone is unpaired, after which nothing is fetched or kept. */
  @Volatile private var closed = false
  /** The piece read last. Fetching ahead starts here. */
  @Volatile private var cursor = 0L
  private var opened = 0
  private var workers = 0

  val size: Long get() = identity?.size ?: 0L

  /**
   * For one opening of the copy. Asks the PC which version it has whenever playing starts afresh, rather than on a jump
   * within the same play, as the copy may have been made again since.
   */
  fun open() {
    synchronized(lock) {
      identify()
      // Played again: the played copies' limit lets it go among the last.
      if (opened == 0) store.touchPlayed(origin.key)
      opened += 1
      broken = null
      if (workers == 0) repeat(threads) { startWorker() }
      lock.notifyAll()
    }
  }

  /**
   * Asks the PC which version it has, unless it said so a moment ago or the copy is still being played. A copy cached
   * whole by the person's choice needs no PC, and one that can't be asked about plays with what is here of it.
   */
  private fun identify() {
    val afresh = opened == 0 && workers == 0 && System.currentTimeMillis() - identifiedAt > freshMs
    if (identity != null && !afresh) return
    val held = store.identityOf(origin.key)
    if (held != null && (store.pinned(origin.key) || store.played(origin.key)) && store.complete(origin.key, held, pieceBytes)) {
      identity = held
      return
    }
    val found = try {
      network.identify(origin)
    } catch (error: IOException) {
      if (held == null) throw error
      identity = held
      return
    }
    store.claim(origin.key, found)
    identity = found
    identifiedAt = System.currentTimeMillis()
  }

  /**
   * Fetches the first `pieces` pieces, for a video that may be opened next, so it starts as soon as it is. Nothing is
   * fetched beyond them until it is opened.
   */
  fun warm(pieces: Int) {
    val known = synchronized(lock) {
      identify()
      identity!!
    }
    val drops = store.dropsOf(origin.key)
    for (index in 0L until pieces) {
      if (index * pieceBytes >= known.size) break
      ensure(index, known, drops, urgent = false)
    }
  }

  fun close() {
    closed = true
    synchronized(lock) { lock.notifyAll() }
  }

  /**
   * Fetches the whole copy and pins it, several pieces at once, telling `progress` the bytes here and the size. Stops
   * once `wanted` says no. Left unfinished, what came stays until the room is needed, and the next try goes on from it.
   */
  fun cache(wanted: () -> Boolean, progress: (Long, Long) -> Unit) {
    val known = synchronized(lock) {
      identify()
      identity!!
    }
    // Its folder may have been deleted since this session learned the version.
    store.claim(origin.key, known)
    store.pin(origin.key, known.size)
    val drops = store.dropsOf(origin.key)
    val failure = fetchAll(known, drops, wanted, progress)
    if (store.complete(origin.key, known, pieceBytes)) return
    store.unpin(origin.key)
    if (wanted()) throw failure ?: IOException("This phone couldn't store the video. Check its free space.")
  }

  /**
   * Fetches the rest of a copy that was played and keeps it whole apart from the others, under `most` bytes for all the
   * played copies together: those played longest ago go to make room. True once it is kept so. False when it is pinned
   * (kept on purpose already), bigger than `most` on its own, or `wanted` said no before it was whole. Left unfinished,
   * what came goes back among the other copies, which the limit trims as usual, and the next play goes on from it.
   */
  fun keepPlayed(wanted: () -> Boolean, most: Long): Boolean {
    val known = synchronized(lock) {
      identify()
      identity!!
    }
    if (store.pinned(origin.key) || known.size > most) return false
    store.claim(origin.key, known)
    if (!store.markPlayed(origin.key)) return false
    val drops = store.dropsOf(origin.key)
    // Made room for first, so the pieces fetched next don't push out the copies that are already whole.
    store.prunePlayed((most - (known.size - store.bytesOf(origin.key))).coerceAtLeast(0), spare = origin.key)
    val still = { wanted() && !store.pinned(origin.key) }
    val failure = fetchAll(known, drops, still) { _, _ -> }
    if (store.pinned(origin.key)) return false
    if (store.complete(origin.key, known, pieceBytes) && store.played(origin.key)) {
      // Another played copy may have been kept meanwhile.
      store.prunePlayed(most, spare = origin.key)
      return true
    }
    store.unmarkPlayed(origin.key)
    if (still()) throw failure ?: IOException("This phone couldn't store the video. Check its free space.")
    return false
  }

  /** Every piece of `known` that isn't here, several at once, until `wanted` says no. Answers the first failure. */
  private fun fetchAll(known: CopyIdentity, drops: Int, wanted: () -> Boolean, progress: (Long, Long) -> Unit): IOException? {
    val pieces = (known.size + pieceBytes - 1) / pieceBytes
    val next = AtomicLong()
    val here = AtomicLong()
    val failure = AtomicReference<IOException>()
    val fetchers = List(threads.coerceAtLeast(1)) {
      thread(isDaemon = true, name = "grabberx-copy-cache") {
        while (failure.get() == null && wanted()) {
          val index = next.getAndIncrement()
          if (index >= pieces) break
          try {
            ensure(index, known, drops, urgent = true)
            progress(here.addAndGet(pieceLength(index, known)), known.size)
          } catch (error: IOException) {
            failure.compareAndSet(null, error)
          }
        }
      }
    }
    fetchers.forEach { it.join() }
    return failure.get()
  }

  fun release() {
    synchronized(lock) {
      opened -= 1
      lock.notifyAll()
    }
  }

  /** Whether `piece` is one this session is about to need, which the store must keep. */
  fun holds(piece: File): Boolean {
    val folder = store.folderOf(origin.key)
    if (piece.parentFile != folder) return false
    val index = piece.name.toLongOrNull() ?: return false
    return index >= cursor && index * pieceBytes < cursor * pieceBytes + ahead()
  }

  /** Fills `target` from `offset` and says how much there was: less than asked only at the end. */
  fun read(offset: Long, length: Int, target: ByteArray): Int {
    val known = identity ?: throw IOException("Not opened.")
    broken?.let { throw it }
    val end = minOf(offset + length, known.size)
    var at = offset
    while (at < end) {
      val index = at / pieceBytes
      if (index != cursor) {
        cursor = index
        store.touch(origin.key, index)
        synchronized(lock) { lock.notifyAll() }
      }
      val from = at - index * pieceBytes
      val count = minOf(pieceLength(index, known) - from, end - at).toInt()
      var got = -1
      for (attempt in 0 until 2) {
        // Played on after its copy was dropped, it is kept again like any other copy that plays.
        ensure(index, known, store.dropsOf(origin.key), urgent = true)
        got = store.read(origin.key, index, from, count, target, (at - offset).toInt())
        // Pruned between the two, which only a very small limit allows: fetched again.
        if (got == count) break
      }
      if (got != count) throw IOException("A piece of the copy couldn't be read.")
      at += count
    }
    return (at - offset).toInt().coerceAtLeast(0)
  }

  private fun pieceLength(index: Long, known: CopyIdentity) = minOf(pieceBytes, known.size - index * pieceBytes)

  /** Makes sure the piece is on the phone, fetching it once however many ask for it at the same time. */
  private fun ensure(index: Long, known: CopyIdentity, drops: Int, urgent: Boolean) {
    if (closed) throw IOException("This phone isn't paired any more.")
    val length = pieceLength(index, known)
    if (store.has(origin.key, index, length)) return
    val mine = FutureTask {
      if (!store.has(origin.key, index, length)) {
        val start = index * pieceBytes
        val bytes = fetchWithRetries(start..start + length - 1, known, if (urgent) TRIES else 1)
        store.put(origin.key, known, index, bytes, drops, keep)
      }
    }
    val task = fetching.putIfAbsent(index, mine) ?: mine
    try {
      if (task === mine) mine.run()
      task.get()
    } catch (error: ExecutionException) {
      val cause = error.cause
      if (cause is CopyChangedException) {
        broken = cause
        // Asked again on the next opening, which throws the old version's pieces away.
        identity = null
      }
      throw cause as? IOException ?: IOException(cause)
    } finally {
      if (task === mine) fetching.remove(index, mine)
    }
  }

  private fun fetchWithRetries(range: LongRange, known: CopyIdentity, tries: Int): ByteArray {
    var tried = 0
    while (true) {
      try {
        return network.bytes(origin, range, known)
      } catch (error: CopyChangedException) {
        throw error
      } catch (error: IOException) {
        tried += 1
        if (tried >= tries) throw error
        Thread.sleep(BACKOFF_MS * tried)
      }
    }
  }

  private fun startWorker() {
    workers += 1
    thread(isDaemon = true, name = "grabberx-copy-ahead") { work() }
  }

  /** Fetches the nearest piece after the cursor that isn't here yet, until the copy has been let go long enough. */
  private fun work() {
    var idleSince = 0L
    while (true) {
      val next = synchronized(lock) {
        val known = identity
        if (known == null || closed) {
          workers -= 1
          return
        }
        if (opened <= 0) {
          if (idleSince == 0L) idleSince = System.currentTimeMillis()
          val left = graceMs - (System.currentTimeMillis() - idleSince)
          if (left <= 0) {
            workers -= 1
            return
          }
          lock.wait(left)
          return@synchronized null
        }
        idleSince = 0L
        val found = nextMissing(known)
        if (found == null) lock.wait(IDLE_WAIT_MS)
        found?.let { Triple(it, known, store.dropsOf(origin.key)) }
      } ?: continue
      try {
        ensure(next.first, next.second, next.third, urgent = false)
      } catch (_: CopyChangedException) {
        // The reader sees it on its next read.
        synchronized(lock) { lock.wait(IDLE_WAIT_MS) }
      } catch (_: Exception) {
        // A piece that couldn't be fetched ahead is asked for again when it is read.
        Thread.sleep(BACKOFF_MS)
      }
    }
  }

  private fun nextMissing(known: CopyIdentity): Long? {
    if (broken != null) return null
    val first = cursor
    val reach = minOf(known.size, first * pieceBytes + ahead())
    var index = first
    while (index * pieceBytes < reach) {
      if (!fetching.containsKey(index) && !store.has(origin.key, index, pieceLength(index, known))) return index
      index += 1
    }
    return null
  }

  companion object {
    /** Big enough that each request runs near the network's speed, small enough to start a video quickly. */
    const val PIECE_BYTES = 4L * 1024 * 1024
    /** Requests at once, which keeps a phone's Wi-Fi or a VPN busy where one connection alone wouldn't. */
    private const val AHEAD_THREADS = 4
    /** How long fetching ahead goes on after the player lets go, which it does on every jump. */
    private const val GRACE_MS = 15_000L
    private const val FRESH_MS = 10_000L
    private const val IDLE_WAIT_MS = 500L
    private const val TRIES = 3
    private const val BACKOFF_MS = 300L
  }
}

/** The copies this app is playing or has played since it started, each under a name of its own for the provider's address. */
class CopySessions(private val store: CopyStore, private val network: CopyNetwork, private val ahead: () -> Long) {
  private val byName = ConcurrentHashMap<String, CopySession>()

  /** The name of the session for `origin`'s copy, the same one as before for the same copy. */
  fun register(origin: CopyOrigin): String {
    val name = name(origin.key)
    byName.compute(name) { _, kept ->
      // The address or the sign-in may change, the copy behind the key doesn't without the version saying so.
      kept?.also { it.origin = origin } ?: CopySession(origin, store, network, ahead, keep = ::holds)
    }
    return name
  }

  fun session(name: String): CopySession? = byName[name]

  /** Whether any session is about to need `piece`. */
  fun holds(piece: File) = byName.values.any { it.holds(piece) }

  fun clear() {
    byName.values.forEach { it.close() }
    byName.clear()
  }

  private fun name(key: String) = MessageDigest.getInstance("SHA-256").digest(key.toByteArray()).take(12).joinToString("") { "%02x".format(it) }
}
