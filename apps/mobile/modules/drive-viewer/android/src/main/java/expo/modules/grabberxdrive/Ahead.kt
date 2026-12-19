package expo.modules.grabberxdrive

import java.io.IOException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ExecutionException
import java.util.concurrent.FutureTask
import kotlin.concurrent.thread

/**
 * Work fetched ahead of time, newest list first: each `replace` drops whatever of the last list hasn't started, so what
 * scrolled out of sight is never fetched. A few threads of its own, started the first time there is work.
 */
class AheadQueue<T>(private val threads: Int, private val work: (T) -> Unit) {
  private val lock = Object()
  private var queue = ArrayDeque<T>()
  private var started = false

  fun replace(items: List<T>) {
    synchronized(lock) {
      queue = ArrayDeque(items)
      if (!started && items.isNotEmpty()) {
        started = true
        repeat(threads) { thread(isDaemon = true, name = "grabberx-drive-ahead") { loop() } }
      }
      lock.notifyAll()
    }
  }

  fun clear() = replace(emptyList())

  /** How many are still waiting to start. */
  val waiting: Int get() = synchronized(lock) { queue.size }

  private fun loop() {
    while (true) {
      val item = synchronized(lock) {
        while (queue.isEmpty()) lock.wait()
        queue.removeFirst()
      }
      // A file that can't be fetched now is asked for again when it is shown.
      runCatching { work(item) }
    }
  }
}

/** The same thing asked for twice at once is made once: the second waits for the first. */
class Once<T> {
  private val running = ConcurrentHashMap<String, FutureTask<T>>()

  fun get(key: String, make: () -> T): T {
    val mine = FutureTask(make)
    val task = running.putIfAbsent(key, mine) ?: mine
    try {
      if (task === mine) mine.run()
      return task.get()
    } catch (error: ExecutionException) {
      throw error.cause as? IOException ?: IOException(error.cause)
    } finally {
      if (task === mine) running.remove(key, mine)
    }
  }
}
