package expo.modules.grabberxdrive

import java.net.InetAddress
import java.net.ServerSocket
import java.util.Collections
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

private class Asked(val method: String, val path: String, val headers: Map<String, String>, val body: String)

private class Reply(val status: Int, val body: ByteArray = ByteArray(0), val headers: List<String> = emptyList()) {
  constructor(status: Int, body: String) : this(status, body.toByteArray())
}

/** A web server of a few lines: Android's classes for tests have none. */
private class FakeGoogle(private val answer: (Asked) -> Reply) {
  private val socket = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
  val asked: MutableList<Asked> = Collections.synchronizedList(mutableListOf())
  val base = "http://127.0.0.1:${socket.localPort}"

  init {
    thread(isDaemon = true) {
      while (!socket.isClosed) {
        val client = runCatching { socket.accept() }.getOrNull() ?: break
        client.use {
          val input = it.getInputStream()
          fun line(): String = buildString {
            while (true) {
              val byte = input.read()
              if (byte < 0 || byte == '\n'.code) break
              if (byte != '\r'.code) append(byte.toChar())
            }
          }
          val first = line().split(" ")
          if (first.size < 2) return@use
          val headers = generateSequence { line().ifEmpty { null } }.associate { text -> text.substringBefore(":").lowercase() to text.substringAfter(":").trim() }
          val body = String(ByteArray(headers["content-length"]?.toInt() ?: 0) { input.read().toByte() })
          val request = Asked(first[0], first[1], headers, body)
          asked += request
          val reply = answer(request)
          val head = listOf("HTTP/1.1 ${reply.status} x", "Content-Length: ${reply.body.size}", "Connection: close") + reply.headers
          it.getOutputStream().run {
            write((head.joinToString("\r\n") + "\r\n\r\n").toByteArray())
            write(reply.body)
            flush()
          }
        }
      }
    }
  }

  fun close() = socket.close()
}

class DriveApiTest {
  private val servers = mutableListOf<FakeGoogle>()
  private var now = 1_000_000L
  private var held: Grant? = grant("1")

  private fun grant(id: String) =
    Grant(JSONObject("""{"id":"$id","clientId":"client","clientSecret":"se&cret","refreshToken":"refresh","rootFolderId":"r","keys":[],"hidden":[]}"""))

  private fun google(answer: (Asked) -> Reply) = FakeGoogle(answer).also { servers += it }
  private val paused = mutableListOf<Long>()
  private fun api(google: FakeGoogle) = DriveApi({ held }, google.base, "${google.base}/token", { now }, pause = { paused += it })
  private fun isToken(request: Asked) = request.path == "/token"

  @After
  fun stop() = servers.forEach { it.close() }

  @Test
  fun getsAnAccessTokenKeepsItAndRenewsItInTime() {
    var tokens = 0
    val google = google { if (isToken(it)) Reply(200, """{"access_token":"t${++tokens}","expires_in":3600}""") else Reply(200, """{"files":[]}""") }
    val api = api(google)
    api.list(null)
    api.list("next page")
    assertEquals(1, tokens)
    val (token, first, second) = google.asked
    assertEquals("client_id=client&client_secret=se%26cret&refresh_token=refresh&grant_type=refresh_token", token.body)
    assertEquals("Bearer t1", first.headers["authorization"])
    assertTrue(second.path.contains("pageToken=next+page"))
    now += 3_590_000
    api.list(null)
    assertEquals("Bearer t2", google.asked.last().headers["authorization"])
  }

  @Test
  fun renewsOnceWhenGoogleRefusesTheToken() {
    var tokens = 0
    val google = google {
      if (isToken(it)) Reply(200, """{"access_token":"t${++tokens}"}""")
      else if (it.headers["authorization"] == "Bearer t1") Reply(401) else Reply(200, "{}")
    }
    api(google).list(null)
    assertEquals(2, tokens)
  }

  @Test
  fun saysTheSignInExpiredUntilThePcSendsAnother() {
    var dead = true
    val google = google { if (!isToken(it)) Reply(200, "{}") else if (dead) Reply(400, """{"error":"invalid_grant"}""") else Reply(200, """{"access_token":"t"}""") }
    val api = api(google)
    assertThrows(ExpiredException::class.java) { api.list(null) }
    assertTrue(api.expired)
    held = grant("2")
    dead = false
    assertFalse(api.expired)
    api.list(null)
  }

  @Test
  fun asksGoogleNothingOnceTheAccessIsTakenBack() {
    val google = google { if (isToken(it)) Reply(200, """{"access_token":"t"}""") else Reply(200, "{}") }
    val api = api(google)
    api.list(null)
    val before = google.asked.size
    held = null
    assertThrows(java.io.IOException::class.java) { api.list(null) }
    assertThrows(java.io.IOException::class.java) { api.bytes("id", 0L..9L) }
    assertEquals(before, google.asked.size)
  }

  @Test
  fun readsExactlyTheBytesAskedForAndOnlyEverGets() {
    val google = google {
      when {
        isToken(it) -> Reply(200, """{"access_token":"t"}""")
        it.path.contains("short") -> Reply(206, ByteArray(3))
        it.path.contains("whole") -> Reply(200, ByteArray(10))
        else -> Reply(206, ByteArray(10) { at -> at.toByte() })
      }
    }
    val api = api(google)
    assertArrayEquals(ByteArray(10) { it.toByte() }, api.bytes("a/b", 5L..14L))
    val request = google.asked.last()
    assertEquals("/drive/v3/files/a%2Fb?alt=media", request.path)
    assertEquals("bytes=5-14", request.headers["range"])
    assertThrows(java.io.IOException::class.java) { api.bytes("short", 5L..14L) }
    assertThrows(java.io.IOException::class.java) { api.bytes("whole", 5L..14L) }
    assertTrue(google.asked.filterNot(::isToken).all { it.method == "GET" })
  }

  @Test
  fun followsNoRedirectWithTheSignIn() {
    val elsewhere = google { Reply(200, "{}") }
    val google = google { if (isToken(it)) Reply(200, """{"access_token":"t"}""") else Reply(302, headers = listOf("Location: ${elsewhere.base}/")) }
    assertThrows(DriveStatusException::class.java) { api(google).list(null) }
    assertEquals(0, elsewhere.asked.size)
  }

  @Test
  fun sendsTheSignInToNoPreviewAddressButGoogles() {
    val google = google { if (isToken(it)) Reply(200, """{"access_token":"t"}""") else Reply(200, """{"thumbnailLink":"https://googleusercontent.com.evil.example/a=s220"}""") }
    assertEquals(null, api(google).preview("id"))
  }

  @Test
  fun requestsRefusedTogetherRenewTheTokenOnce() {
    var tokens = 0
    val google = google {
      if (isToken(it)) Reply(200, """{"access_token":"t${++tokens}"}""")
      else if (it.headers["authorization"] == "Bearer t1") Reply(401) else Reply(206, ByteArray(1))
    }
    val api = api(google)
    val failures = Collections.synchronizedList(mutableListOf<Throwable>())
    List(6) { thread { runCatching { api.bytes("f", 0L..0L) }.onFailure { error -> failures += error } } }.forEach { it.join(5000) }
    assertEquals(emptyList<Throwable>(), failures.toList())
    assertEquals(2, tokens)
  }

  @Test
  fun keepsListedPreviewAddressesToItselfAndTrustsThemNoMore() {
    val google = google {
      when {
        isToken(it) -> Reply(200, """{"access_token":"t"}""")
        it.path.contains("fields=thumbnailLink") -> Reply(200, "{}")
        else -> Reply(200, """{"files":[{"id":"a","thumbnailLink":"https://evil.example/a=s220"}]}""")
      }
    }
    val api = api(google)
    assertFalse(api.list(null).getJSONArray("files").getJSONObject(0).has("thumbnailLink"))
    assertEquals(null, api.preview("a"))
    // The listed address wasn't Google's, so Google was asked for one.
    assertTrue(google.asked.last().path.startsWith("/drive/v3/files/a?fields=thumbnailLink"))
  }

  @Test
  fun asksForCompressedCompactListsAndExactUncompressedBytes() {
    val google = google { if (isToken(it)) Reply(200, """{"access_token":"t"}""") else if (it.path.contains("alt=media")) Reply(206, ByteArray(2)) else Reply(200, "{}") }
    val api = api(google)
    api.list(null)
    val list = google.asked.last()
    assertTrue(list.path.contains("prettyPrint=false"))
    assertTrue(list.headers["user-agent"]!!.contains("gzip"))
    assertEquals("gzip", list.headers["accept-encoding"])
    api.bytes("f", 0L..1L)
    val media = google.asked.last()
    assertEquals("identity", media.headers["accept-encoding"])
    assertFalse(media.path.contains("prettyPrint"))
  }

  @Test
  fun readsACompressedList() {
    val packed = java.io.ByteArrayOutputStream().also { out -> java.util.zip.GZIPOutputStream(out).use { it.write("""{"files":[{"id":"a"}]}""".toByteArray()) } }.toByteArray()
    val google = google { if (isToken(it)) Reply(200, """{"access_token":"t"}""") else Reply(200, packed, listOf("Content-Encoding: gzip", "Content-Type: application/json")) }
    assertEquals("a", api(google).list(null).getJSONArray("files").getJSONObject(0).getString("id"))
  }

  @Test
  fun asksAgainWhenGoogleSaysToWaitAndKeepsToItsWord() {
    var pages = 0
    val google = google {
      when {
        isToken(it) -> Reply(200, """{"access_token":"t"}""")
        ++pages == 1 -> Reply(429, ByteArray(0), listOf("Retry-After: 2"))
        pages == 2 -> Reply(503)
        else -> Reply(200, """{"files":[]}""")
      }
    }
    api(google).list(null)
    assertEquals(3, pages)
    assertEquals(2000L, paused[0])
    assertTrue(paused[1] in 800L..1200L)
  }

  @Test
  fun waitsOnA403ThatNamesARateLimitButNotOnOneThatRefusesAccess() {
    var pages = 0
    val google = google {
      when {
        isToken(it) -> Reply(200, """{"access_token":"t"}""")
        ++pages == 1 -> Reply(403, """{"error":{"errors":[{"reason":"userRateLimitExceeded"}],"code":403}}""")
        else -> Reply(200, """{"files":[]}""")
      }
    }
    api(google).list(null)
    assertEquals(2, pages)
    assertEquals(1, paused.size)
    var refused = 0
    val denied = google { if (isToken(it)) Reply(200, """{"access_token":"t"}""") else { refused += 1; Reply(403, """{"error":{"errors":[{"reason":"insufficientFilePermissions"}]}}""") } }
    assertEquals(403, assertThrows(DriveStatusException::class.java) { api(denied).list(null) }.status)
    assertEquals(1, refused)
  }

  @Test
  fun givesUpAfterThreeTriesAndNeverRetriesWhatWontChange() {
    var asked = 0
    val busy = google { if (isToken(it)) Reply(200, """{"access_token":"t"}""") else { asked += 1; Reply(503) } }
    val error = assertThrows(DriveStatusException::class.java) { api(busy).list(null) }
    assertEquals(503, error.status)
    assertEquals(3, asked)
    asked = 0
    val gone = google { if (isToken(it)) Reply(200, """{"access_token":"t"}""") else { asked += 1; Reply(404) } }
    assertThrows(DriveStatusException::class.java) { api(gone).bytes("f", 0L..1L) }
    assertEquals(1, asked)
  }

  @Test
  fun theFileBeingOpenedGoesAheadOfWhatIsFetchedAhead() {
    val lanes = Lanes(3)
    val order = Collections.synchronizedList(mutableListOf<String>())
    val gate = java.util.concurrent.CountDownLatch(1)
    // One request fetching ahead holds a place; AHEAD may use only one of three, so the next AHEAD waits.
    val first = thread { lanes.run(Priority.AHEAD) { gate.await() } }
    Thread.sleep(50)
    val ahead = thread { lanes.run(Priority.AHEAD) { order += "ahead" } }
    Thread.sleep(50)
    val open = thread { lanes.run(Priority.OPEN) { order += "open" } }
    open.join(1000)
    assertEquals(listOf("open"), order.toList())
    gate.countDown()
    first.join(1000)
    ahead.join(1000)
    assertEquals(listOf("open", "ahead"), order.toList())
  }

  @Test
  fun readsWhereChangesStartAndWhatChangedSince() {
    val google = google {
      when {
        isToken(it) -> Reply(200, """{"access_token":"t"}""")
        it.path.startsWith("/drive/v3/changes/startPageToken") -> Reply(200, """{"startPageToken":"41"}""")
        it.path.startsWith("/drive/v3/changes?") -> Reply(200, """{"newStartPageToken":"42","changes":[{"fileId":"a","removed":true}]}""")
        else -> Reply(404)
      }
    }
    val api = api(google)
    assertEquals("41", api.startPageToken())
    val page = api.changes("41")
    assertEquals("42", page.getString("newStartPageToken"))
    val asked = google.asked.last()
    assertTrue(asked.path.contains("pageToken=41"))
    assertTrue(asked.path.contains("includeRemoved=true"))
    assertTrue(java.net.URLDecoder.decode(asked.path, "UTF-8").contains("trashed)"))
    assertTrue(google.asked.filterNot(::isToken).all { it.method == "GET" })
  }
}
