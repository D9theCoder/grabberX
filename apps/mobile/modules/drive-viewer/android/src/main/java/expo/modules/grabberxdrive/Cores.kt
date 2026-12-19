package expo.modules.grabberxdrive

import java.security.MessageDigest
import java.util.concurrent.ExecutionException
import java.util.concurrent.Executors
import java.util.concurrent.FutureTask

/** Work that only computes (opening records and blocks), shared out over the phone's cores. */
object Cores {
  private val count = Runtime.getRuntime().availableProcessors().coerceIn(2, 8)
  private val pool by lazy { Executors.newFixedThreadPool(count) { Thread(it, "grabberx-drive-open").apply { isDaemon = true } } }

  /**
   * Runs `work` over 0 until `size` in parts of at least `least`, and returns once all are done. The calling thread does
   * the first part itself. Throws what the first part that failed threw. `work` must not call this again.
   */
  fun split(size: Int, least: Int, work: (IntRange) -> Unit) {
    if (size <= 0) return
    val parts = (size / least.coerceAtLeast(1)).coerceIn(1, count)
    if (parts == 1) return work(0 until size)
    val ranges = (0 until parts).map { part -> (size.toLong() * part / parts).toInt() until (size.toLong() * (part + 1) / parts).toInt() }
    val others = ranges.drop(1).map { range -> FutureTask { work(range) }.also(pool::execute) }
    val own = runCatching { work(ranges[0]) }
    // All are waited for, even after a failure: none may still be writing once this returns.
    val failures = others.mapNotNull { task ->
      try {
        task.get()
        null
      } catch (error: ExecutionException) {
        error.cause ?: error
      }
    }
    own.getOrThrow()
    failures.firstOrNull()?.let { throw it }
  }
}

private val digests = object : ThreadLocal<MessageDigest>() {
  override fun initialValue(): MessageDigest = MessageDigest.getInstance("SHA-1")
}
private const val HEX = "0123456789abcdef"

/** The name a cached piece or preview has on disk: the SHA-1 of what it is, in hex. Asked for every tile that scrolls by. */
fun cacheName(key: String): String {
  val hash = digests.get()!!.digest(key.toByteArray())
  val name = CharArray(hash.size * 2)
  hash.forEachIndexed { at, byte ->
    name[at * 2] = HEX[(byte.toInt() shr 4) and 15]
    name[at * 2 + 1] = HEX[byte.toInt() and 15]
  }
  return String(name)
}
