package expo.modules.grabberxdrive

import java.io.IOException
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import kotlin.concurrent.thread
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AheadTest {
  @Test
  fun aNewListReplacesWhatHasNotStarted() {
    val gate = CountDownLatch(1)
    val done = Collections.synchronizedList(mutableListOf<Int>())
    val finished = CountDownLatch(3)
    val queue = AheadQueue<Int>(1) {
      if (it == 0) gate.await()
      done += it
      finished.countDown()
    }
    queue.replace(listOf(0, 1, 2, 3))
    Thread.sleep(100)
    // 0 is under way; 1 to 3 scrolled out of sight.
    queue.replace(listOf(7, 8))
    gate.countDown()
    assertTrue(finished.await(2, TimeUnit.SECONDS))
    Thread.sleep(50)
    assertEquals(listOf(0, 7, 8), done.toList())
    assertEquals(0, queue.waiting)
  }

  @Test
  fun aFailureDoesNotStopTheRest() {
    val done = CountDownLatch(1)
    val queue = AheadQueue<Int>(1) { if (it == 1) throw IOException("offline") else done.countDown() }
    queue.replace(listOf(1, 2))
    assertTrue(done.await(2, TimeUnit.SECONDS))
  }

  @Test
  fun theSameThingAskedTwiceAtOnceIsMadeOnce() {
    val once = Once<String>()
    val made = AtomicInteger()
    val gate = CountDownLatch(1)
    val results = Collections.synchronizedList(mutableListOf<String>())
    val workers = List(4) { thread { results += once.get("a") { gate.await(); "x${made.incrementAndGet()}" } } }
    Thread.sleep(100)
    gate.countDown()
    workers.forEach { it.join(2000) }
    assertEquals(1, made.get())
    assertEquals(List(4) { "x1" }, results.toList())
    // Done, so the next ask makes it again.
    assertEquals("x2", once.get("a") { "x${made.incrementAndGet()}" })
    assertThrows(IOException::class.java) { once.get("b") { throw IOException("offline") } }
  }
}
