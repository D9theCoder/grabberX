package expo.modules.grabberxsystem

import com.facebook.react.modules.network.OkHttpClientProvider
import java.util.concurrent.TimeUnit
import okhttp3.ConnectionPool
import okhttp3.OkHttpClient

/**
 * The connections of `fetch` and of the pictures. Everything asked of the PC shares one, and React Native's own client
 * never looks whether that still works: after the PC slept, or the phone changed networks, each request waited on the
 * dead one for as long as Android kept it, so the app stayed detached until grabberX on the PC was restarted.
 */
object PcConnections {
  private const val PING_MS = 10_000L
  private const val CONNECT_SECONDS = 15L

  private val pool = ConnectionPool(16, 5, TimeUnit.MINUTES)

  /** Before React Native, `fetch` or expo-image makes its client. */
  fun install() = OkHttpClientProvider.setOkHttpClientFactory { tuned(OkHttpClientProvider.createClientBuilder(), pool).build() }

  /** A connection that leaves a ping unanswered until the next one is due ends, and with it all that waits on it. */
  fun tuned(builder: OkHttpClient.Builder, pool: ConnectionPool, pingMs: Long = PING_MS): OkHttpClient.Builder =
    builder
      .connectionPool(pool)
      .pingInterval(pingMs, TimeUnit.MILLISECONDS)
      .connectTimeout(CONNECT_SECONDS, TimeUnit.SECONDS)

  /** Lets go of the connections nothing is being read from, so the next request makes a new one. Not on the main thread: it closes sockets. */
  fun drop() = pool.evictAll()
}
