package expo.modules.grabberxdrive

import java.io.IOException
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask

/** The pieces read last, opened, in memory only. A piece asked for twice at once is fetched once. */
class Pieces(private val most: Int) {
  private val held = object : LinkedHashMap<String, FutureTask<ByteArray>>(32, 0.75f, true) {
    override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, FutureTask<ByteArray>>) = size > most
  }
  private val ahead = Executors.newFixedThreadPool(2) { Thread(it, "grabberx-drive-ahead").apply { isDaemon = true } }

  fun get(key: String, fetch: () -> ByteArray): ByteArray {
    val task = synchronized(held) { held.getOrPut(key) { FutureTask(fetch) } }
    // Does nothing when another thread is at it already.
    task.run()
    try {
      return task.get()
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
}

/**
 * Any part of one file on Drive, encrypted or not, as if it were a file here. It is fetched about a megabyte at a time,
 * always whole encrypted blocks, and the piece after the one being read comes ahead of time.
 */
class DriveReader(
  private val fileId: String,
  val size: Long,
  private val sealed: SealedFile?,
  private val pieces: Pieces,
  private val bytes: (fileId: String, range: LongRange) -> ByteArray,
) {
  private val blockBytes = sealed?.blockBytes ?: PIECE_BYTES
  private val blocksInPiece = maxOf(1, PIECE_BYTES / blockBytes)
  private val pieceBytes = blocksInPiece.toLong() * blockBytes
  private var last = -1L

  /** Fills `target` from byte `offset` and says how much there was: less than asked for only at the end. */
  fun read(offset: Long, length: Int, target: ByteArray): Int {
    val end = minOf(offset + length, size)
    var at = offset
    while (at < end) {
      val index = at / pieceBytes
      val piece = pieces.get(key(index)) { fetch(index) }
      // Only for someone reading on: a jump says nothing about what comes next.
      if (index != last && index == last + 1 && (index + 1) * pieceBytes < size) pieces.prepare(key(index + 1)) { fetch(index + 1) }
      last = index
      val from = (at - index * pieceBytes).toInt()
      val count = minOf(piece.size - from, (end - at).toInt())
      if (count <= 0) throw DamagedException()
      System.arraycopy(piece, from, target, (at - offset).toInt(), count)
      at += count
    }
    return (at - offset).toInt().coerceAtLeast(0)
  }

  private fun key(index: Long) = "$fileId:$index"

  private fun fetch(index: Long): ByteArray {
    val start = index * pieceBytes
    val end = minOf(start + pieceBytes, size) - 1
    if (sealed == null) return bytes(fileId, start..end)
    val first = index * blocksInPiece
    val final = end / blockBytes
    return sealed.openBlocks(first, final, bytes(fileId, sealed.rangeOf(first, final)))
  }

  companion object {
    private const val PIECE_BYTES = 1024 * 1024
  }
}
