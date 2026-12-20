package expo.modules.grabberxdrive

import java.io.File
import java.io.IOException
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask

/**
 * The pieces read last, opened, in memory only, up to `budget` bytes. A piece asked for twice at once is fetched once.
 * `most` caps how many are held whatever their size.
 */
class Pieces(private val most: Int, private val budget: Long = 40L * 1024 * 1024) {
  private val held = LinkedHashMap<String, FutureTask<ByteArray>>(32, 0.75f, true)
  private val ahead = Executors.newFixedThreadPool(AHEAD_THREADS) { Thread(it, "grabberx-drive-ahead").apply { isDaemon = true } }

  fun get(key: String, fetch: () -> ByteArray): ByteArray {
    val task = synchronized(held) { held.getOrPut(key) { FutureTask(fetch) } }
    // Does nothing when another thread is at it already.
    task.run()
    try {
      return task.get().also { trim() }
    } catch (error: ExecutionException) {
      synchronized(held) { if (held[key] === task) held.remove(key) }
      throw error.cause as? IOException ?: IOException(error.cause)
    }
  }

  fun prepare(key: String, fetch: () -> ByteArray) {
    if (synchronized(held) { held.containsKey(key) }) return
    ahead.execute { runCatching { get(key, fetch) } }
  }

  fun clear() = synchronized(held) { held.clear() }

  /** Lets go of the longest unused pieces past the budget. Pieces still on their way weigh nothing yet. */
  private fun trim() = synchronized(held) {
    var total = held.values.sumOf { if (it.isDone) runCatching { it.get().size.toLong() }.getOrDefault(0L) else 0L }
    val each = held.entries.iterator()
    while ((total > budget || held.size > most) && each.hasNext()) {
      val (_, task) = each.next()
      if (!task.isDone) continue
      total -= runCatching { task.get().size.toLong() }.getOrDefault(0L)
      each.remove()
    }
  }

  companion object {
    private const val AHEAD_THREADS = 8
  }
}

/**
 * Marks a cached file as just used, so it is among the last to go. Only once an hour: writing it at every look costs the
 * disk more than the order is worth.
 */
fun noteUsed(file: File, usedAt: Long) {
  val now = System.currentTimeMillis()
  if (now - usedAt > TOUCH_EVERY_MS) file.setLastModified(now)
}

private const val TOUCH_EVERY_MS = 60L * 60 * 1000

fun bytesIn(dir: File): Long = dir.listFiles()?.sumOf { it.length() } ?: 0L

/** Brings a flat folder down to `limit` bytes, the longest unused files first out. */
fun pruneFolder(dir: File, limit: Long) {
  val files = dir.listFiles()?.sortedBy { it.lastModified() } ?: return
  var total = files.sumOf { it.length() }
  for (file in files) {
    if (total <= limit) break
    total -= file.length()
    file.delete()
  }
}

/** Deletes a flat folder's files but not the folder, nor a file another thread is still writing. */
fun emptyFolder(dir: File) {
  val now = System.currentTimeMillis()
  dir.listFiles()?.forEach { file -> if (!file.name.endsWith(".part") || now - file.lastModified() > STALE_PART_MS) file.delete() }
}

private const val STALE_PART_MS = 10L * 60 * 1000

/**
 * Pieces of files kept on disk exactly as they came from Drive: still encrypted for an encrypted file, and opened again
 * each time they are read, so a copy of the folder is no use without the key. A second look at a photo, or a video
 * watched again, costs no network. The longest unused go first once it holds more than `limit` bytes.
 */
class PieceStore(private val dir: File, private val limit: () -> Long) {
  private var written = 0

  fun get(key: String): ByteArray? {
    val file = fileOf(key)
    return try {
      file.readBytes().also { noteUsed(file, file.lastModified()) }
    } catch (_: IOException) {
      null
    }
  }

  fun put(key: String, bytes: ByteArray) {
    try {
      dir.mkdirs()
      val temp = File.createTempFile("piece", ".part", dir)
      temp.writeBytes(bytes)
      if (!temp.renameTo(fileOf(key))) temp.delete()
    } catch (_: IOException) {
      // Only a copy: the piece is fetched again next time.
      return
    }
    if (synchronized(this) { ++written % PRUNE_EVERY == 0 }) prune()
  }

  fun forget(key: String) {
    fileOf(key).delete()
  }

  fun prune() = pruneFolder(dir, limit())

  fun bytes(): Long = bytesIn(dir)

  /** For Clear, while files may be read and written. A piece being read is in memory already, or is fetched again. */
  fun empty() = emptyFolder(dir)

  fun clear() {
    dir.deleteRecursively()
  }

  private fun fileOf(key: String) = File(dir, cacheName(key))

  companion object {
    private const val PRUNE_EVERY = 16
  }
}

/**
 * Any part of one file on Drive, encrypted or not, as if it were a file here. It is fetched about two megabytes at a
 * time, always whole encrypted blocks, and a reader that reads on gets the next pieces ahead of time, as many as it
 * may the moment it reads in order. A photo (`whole`) is read whole anyway, so it comes in one request.
 */
class DriveReader(
  private val fileId: String,
  val size: Long,
  private val sealed: SealedFile?,
  private val pieces: Pieces,
  private val store: PieceStore? = null,
  whole: Boolean = false,
  /** False for a copy made to keep: it reads what the store holds but adds nothing, so it pushes no opened file out. */
  private val saveToStore: Boolean = true,
  private val bytes: (fileId: String, range: LongRange) -> ByteArray,
) {
  private val blockBytes = (sealed?.blockBytes ?: PIECE_BYTES).toLong()
  private val pieceBytes: Long =
    if (whole && size in 1..WHOLE_BYTES) ((size + blockBytes - 1) / blockBytes) * blockBytes
    else maxOf(1L, PIECE_BYTES / blockBytes) * blockBytes
  private val blocksInPiece = pieceBytes / blockBytes
  private var last = -1L
  /** How many pieces in a row were read in order, which sets how far ahead to fetch. */
  private var run = 0

  /** Fills `target` from byte `offset` and says how much there was: less than asked for only at the end. */
  fun read(offset: Long, length: Int, target: ByteArray): Int {
    val end = minOf(offset + length, size)
    var at = offset
    while (at < end) {
      val index = at / pieceBytes
      val piece = pieces.get(key(index)) { fetch(index) }
      if (index != last) {
        // Only for someone reading on: a jump says nothing about what comes next. One back to the start does: a video's
        // index can be at its end, so a player reads that first and then plays from the beginning.
        run = if (index == last + 1 || index == 0L) run + 1 else 0
        if (run > 0) {
          // As deep as it goes at once: what is read in order is played on, and waiting costs more than data.
          val depth = MAX_AHEAD
          for (next in index + 1..index + depth) if (next * pieceBytes < size) pieces.prepare(key(next)) { fetch(next) }
        }
      }
      last = index
      val from = (at - index * pieceBytes).toInt()
      val count = minOf(piece.size - from, (end - at).toInt())
      if (count <= 0) throw DamagedException()
      System.arraycopy(piece, from, target, (at - offset).toInt(), count)
      at += count
    }
    return (at - offset).toInt().coerceAtLeast(0)
  }

  private fun key(index: Long) = "$fileId:$pieceBytes:$index"

  private fun fetch(index: Long): ByteArray {
    val start = index * pieceBytes
    val end = minOf(start + pieceBytes, size) - 1
    val range = if (sealed == null) start..end else sealed.rangeOf(index * blocksInPiece, end / blockBytes)
    val kept = store?.get(key(index))
    if (kept != null) {
      try {
        return open(index, end, kept)
      } catch (_: IOException) {
        // Damaged on disk: fetched again below.
        store?.forget(key(index))
      }
    }
    val fetched = bytes(fileId, range)
    val opened = open(index, end, fetched)
    if (saveToStore) store?.put(key(index), fetched)
    return opened
  }

  private fun open(index: Long, end: Long, raw: ByteArray): ByteArray {
    if (sealed == null) {
      if (raw.size.toLong() != end - index * pieceBytes + 1) throw DamagedException()
      return raw
    }
    return sealed.openBlocks(index * blocksInPiece, end / blockBytes, raw)
  }

  companion object {
    private const val PIECE_BYTES = 2L * 1024 * 1024
    /** A photo up to this size comes in one request. */
    const val WHOLE_BYTES = 24L * 1024 * 1024
    /** 16 MB ahead, a few seconds of even a heavy video, inside the 64 MB of pieces held in memory. */
    private const val MAX_AHEAD = 8
  }
}
