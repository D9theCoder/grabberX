package expo.modules.grabberxsystem

import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import okhttp3.Call
import okhttp3.Callback
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** A PC whose connections are open and dead: it takes them, and nothing ever comes back. */
private class SilentPc {
  private val server = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
  val taken: MutableList<Socket> = Collections.synchronizedList(mutableListOf())
  val url = "http://127.0.0.1:${server.localPort}/m/api/access"

  init {
    thread(isDaemon = true) {
      while (!server.isClosed) taken += runCatching { server.accept() }.getOrNull() ?: break
    }
  }

  fun close() {
    server.close()
    taken.forEach { it.close() }
  }
}

class PcConnectionsTest {
  private val pc = SilentPc()
  private val pool = ConnectionPool(16, 5, TimeUnit.MINUTES)

  @After fun close() = pc.close()

  private fun client(pingMs: Long) =
    PcConnections.tuned(OkHttpClient.Builder().readTimeout(0, TimeUnit.MILLISECONDS), pool, pingMs)
      .protocols(listOf(Protocol.H2_PRIOR_KNOWLEDGE))
      .retryOnConnectionFailure(false)
      .build()

  /** Counts down once the request ended, however it did. */
  private fun ask(client: OkHttpClient): Pair<Call, CountDownLatch> {
    val ended = CountDownLatch(1)
    val call = client.newCall(Request.Builder().url(pc.url).build())
    call.enqueue(object : Callback {
      override fun onFailure(call: Call, e: IOException) = ended.countDown()
      override fun onResponse(call: Call, response: Response) = response.close().also { ended.countDown() }
    })
    return call to ended
  }

  private fun connections(wanted: Int): Int {
    val end = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
    while (pc.taken.size < wanted && System.nanoTime() < end) Thread.sleep(10)
    return pc.taken.size
  }

  @Test fun `a request on a dead connection ends by itself, and the next one makes a new connection`() {
    val client = client(pingMs = 100)
    assertTrue(ask(client).second.await(5, TimeUnit.SECONDS))
    val (next, _) = ask(client)
    assertEquals(2, connections(2))
    next.cancel()
  }

  @Test fun `after a request was given up, dropping the connections gives the next one a new connection`() {
    val client = client(pingMs = 0)
    val (first, ended) = ask(client)
    assertEquals(1, connections(1))
    // Long enough that the request itself is on the connection, as when the app gives up after its 3 seconds.
    Thread.sleep(300)
    first.cancel()
    assertTrue(ended.await(5, TimeUnit.SECONDS))
    Thread.sleep(100)
    assertEquals(1, pool.connectionCount())
    pool.evictAll()
    val (next, _) = ask(client)
    assertEquals(2, connections(2))
    next.cancel()
  }
}
