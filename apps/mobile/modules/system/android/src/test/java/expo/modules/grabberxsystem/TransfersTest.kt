package expo.modules.grabberxsystem

import java.io.File
import java.net.InetAddress
import java.net.ServerSocket
import java.util.Collections
import java.util.concurrent.CompletableFuture
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutionException
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

private class Reply(val status: Int, val body: ByteArray = ByteArray(0), val headers: List<String> = emptyList(), val says: Int = body.size)

/** A PC of a few lines, with a thread for each request: Android's classes for tests have no server. */
private class FakePc(private val answer: (Map<String, String>) -> Reply) {
  private val socket = ServerSocket(0, 200, InetAddress.getLoopbackAddress())
  val asked: MutableList<Map<String, String>> = Collections.synchronizedList(mutableListOf())
  val url = "http://127.0.0.1:${socket.localPort}/m/file"

  init {
    thread(isDaemon = true) {
      while (!socket.isClosed) {
        val client = runCatching { socket.accept() }.getOrNull() ?: break
        thread(isDaemon = true) {
          runCatching {
            client.use {
              val lines = it.getInputStream().bufferedReader(Charsets.ISO_8859_1)
              lines.readLine() ?: return@use
              val headers = generateSequence { lines.readLine()?.ifEmpty { null } }
                .associate { text -> text.substringBefore(":").lowercase() to text.substringAfter(":").trim() }
              asked += headers
              val reply = answer(headers)
              val head = listOf("HTTP/1.1 ${reply.status} x", "Content-Length: ${reply.says}", "Connection: close") + reply.headers
              it.getOutputStream().run {
                write((head.joinToString("\r\n") + "\r\n\r\n").toByteArray())
                write(reply.body)
                flush()
              }
            }
          }
        }
      }
    }
  }

  fun close() = socket.close()
}

class TransfersTest {
  @get:Rule val folder = TemporaryFolder()
  private val pcs = mutableListOf<FakePc>()
  private val transfers = Transfers()
  private val whole = ByteArray(300_000) { (it % 251).toByte() }

  private fun pc(answer: (Map<String, String>) -> Reply) = FakePc(answer).also { pcs += it }

  private fun start(pc: FakePc, file: File, id: String = file.name) = CompletableFuture<Long>().also { future ->
    transfers.start(id, pc.url, file, mapOf("Cookie" to "gather_m=1")) { result -> result.fold(future::complete, future::completeExceptionally) }
  }

  private fun CompletableFuture<Long>.size() = get(10, TimeUnit.SECONDS)

  @After
  fun stop() = pcs.forEach { it.close() }

  @Test
  fun savesAFileWithTheHeadersItWasGiven() {
    val pc = pc { Reply(200, whole) }
    val file = File(folder.root, "new/one.part")
    assertEquals(whole.size.toLong(), start(pc, file).size())
    assertArrayEquals(whole, file.readBytes())
    assertEquals("gather_m=1", pc.asked[0]["cookie"])
    assertFalse("range" in pc.asked[0])
  }

  @Test
  fun goesOnFromTheBytesThatAreHere() {
    val pc = pc { Reply(206, whole.copyOfRange(1000, whole.size), listOf("Content-Range: bytes 1000-${whole.size - 1}/${whole.size}")) }
    val file = folder.newFile().apply { writeBytes(whole.copyOf(1000)) }
    assertEquals(whole.size.toLong(), start(pc, file).size())
    assertEquals("bytes=1000-", pc.asked[0]["range"])
    assertArrayEquals(whole, file.readBytes())
  }

  @Test
  fun startsOverWhenThePcSendsTheWholeFile() {
    val file = folder.newFile().apply { writeBytes(ByteArray(5000)) }
    assertEquals(whole.size.toLong(), start(pc { Reply(200, whole) }, file).size())
    assertArrayEquals(whole, file.readBytes())
  }

  @Test
  fun aFileThatWasWholeAlreadyIsDone() {
    val file = folder.newFile().apply { writeBytes(whole) }
    assertEquals(whole.size.toLong(), start(pc { Reply(416, headers = listOf("Content-Range: bytes */${whole.size}")) }, file).size())
    assertArrayEquals(whole, file.readBytes())
  }

  @Test
  fun aPartOfAnotherFileGoes() {
    val file = folder.newFile().apply { writeBytes(whole) }
    val pc = pc { Reply(416, headers = listOf("Content-Range: bytes */12")) }
    assertThrows(ExecutionException::class.java) { start(pc, file).size() }
    assertFalse(file.exists())
  }

  @Test
  fun aRefusalLeavesThePartAsItWas() {
    val file = folder.newFile().apply { writeBytes(whole.copyOf(1000)) }
    val pc = pc { Reply(404, "gone".toByteArray()) }
    val failure = assertThrows(ExecutionException::class.java) { start(pc, file).size() }
    assertEquals("HTTP 404", failure.cause?.message)
    assertEquals(1000, file.length())
  }

  @Test
  fun aConnectionThatDropsFailsAndKeepsWhatCame() {
    val file = folder.newFile()
    val pc = pc { Reply(200, whole.copyOf(1000), says = whole.size) }
    assertThrows(ExecutionException::class.java) { start(pc, file).size() }
    assertEquals(1000, file.length())
  }

  @Test
  fun runsAHundredAndTwentyEightSideBySide() {
    val together = CountDownLatch(128)
    // Nobody is answered until all have asked, which never happens with a limit under that.
    val pc = pc {
      together.countDown()
      Reply(if (together.await(10, TimeUnit.SECONDS)) 200 else 503, byteArrayOf(1))
    }
    val jobs = (1..128).map { start(pc, File(folder.root, "$it.part")) }
    jobs.forEach { assertEquals(1L, it.get(20, TimeUnit.SECONDS)) }
  }

  @Test
  fun stopsWhenItIsCancelledBeforeOrAfterItBegan() {
    val asked = CountDownLatch(1)
    val pc = pc {
      asked.countDown()
      Thread.sleep(5000)
      Reply(200, whole)
    }
    val running = start(pc, File(folder.root, "a.part"))
    assertTrue(asked.await(5, TimeUnit.SECONDS))
    transfers.cancel("a.part")
    assertThrows(ExecutionException::class.java) { running.get(2, TimeUnit.SECONDS) }

    transfers.cancel("b.part")
    val late = start(pc, File(folder.root, "b.part"))
    assertThrows(ExecutionException::class.java) { late.get(2, TimeUnit.SECONDS) }
  }
}
