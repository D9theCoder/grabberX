package expo.modules.grabberxdrive

import java.io.IOException
import java.nio.ByteBuffer
import java.util.Collections
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** What makes reading Drive fast must change nothing about what is read. */
class FasterTest {
  private val secret = ByteArray(32) { it.toByte() }
  private val keyId = ByteArray(8) { 7 }
  private val salt = ByteArray(32) { 9 }
  private val blockBytes = 64 * 1024

  /** A file of many blocks as the PC would write it (the fixture has three); the app itself can't make one. */
  private fun seal(plain: ByteArray): ByteArray {
    val header = ByteBuffer.allocate(HEADER_BYTES).put("GBXE".toByteArray()).put(1).put(ByteArray(3))
      .putInt(blockBytes).putInt(0).putLong(plain.size.toLong()).put(keyId).put(salt).array()
    val key = SecretKeySpec(hkdf(secret, salt, "grabberx.drive.v1 data"), "AES")
    val blocks = (plain.indices step blockBytes).map { from ->
      val cipher = Cipher.getInstance("AES/GCM/NoPadding")
      val nonce = ByteBuffer.allocate(NONCE_BYTES).putInt(0).putLong((from / blockBytes).toLong()).array()
      cipher.init(Cipher.ENCRYPT_MODE, key, GCMParameterSpec(TAG_BYTES * 8, nonce))
      cipher.updateAAD(header)
      cipher.doFinal(plain, from, minOf(blockBytes, plain.size - from))
    }
    return header + blocks.reduce(ByteArray::plus)
  }

  private fun opened(size: Int) = SealedFile(secret, keyId, salt, size.toLong(), blockBytes, 0)

  @Test
  fun opensManyBlocksAcrossCoresAndNoticesOneChangedByte() {
    val plain = ByteArray(40 * blockBytes + 123) { (it * 31 + it / 999).toByte() }
    val sealed = seal(plain)
    val one = opened(plain.size)
    val range = one.rangeOf(0, 40)
    val body = sealed.copyOfRange(range.first.toInt(), range.last.toInt() + 1)
    assertArrayEquals(plain, one.openBlocks(0, 40, body))
    for (at in listOf(0, body.size / 2, body.size - 1)) {
      val changed = body.copyOf().also { it[at] = (it[at] + 1).toByte() }
      assertThrows(DamagedException::class.java) { one.openBlocks(0, 40, changed) }
    }
  }

  @Test
  fun splitsWorkWithoutMissingOrRepeatingAnyAndPassesOnAFailure() {
    for (size in listOf(0, 1, 49, 50, 1000, 1001)) {
      val done = Collections.synchronizedList(mutableListOf<Int>())
      Cores.split(size, 50) { part -> done += part }
      assertEquals((0 until size).toList(), done.sorted())
    }
    assertThrows(IOException::class.java) { Cores.split(1000, 1) { part -> if (999 in part) throw IOException("no") } }
  }

  @Test
  fun namesWhatIsCachedAsBefore() {
    // "abc" is the standard's own example: files cached by an earlier version keep being found.
    assertEquals("a9993e364706816aba3e25717850c26c9cd0d89d", cacheName("abc"))
  }

  @Test
  fun fetchesTheNextPagesWhileOneIsRead() {
    val asked = Collections.synchronizedList(mutableListOf<String?>())
    val next = mapOf<String?, String?>(null to "1", "1" to "2", "2" to "3", "3" to "4", "4" to null)
    val pages = PagesAhead<String>(2, { page -> next[page.takeIf { it != "first" }] }) { token -> asked += token; token ?: "first" }
    assertEquals("first", pages.get(null))
    Thread.sleep(100)
    // Two ahead and no more, however long the first is looked at.
    assertEquals(listOf(null, "1", "2"), asked.toList())
    assertEquals(listOf("1", "2", "3", "4"), listOf("1", "2", "3", "4").map { pages.get(it) })
    assertEquals(listOf(null, "1", "2", "3", "4"), asked.toList())
  }

  @Test
  fun aPageThatFailedAheadFailsWhenItIsAskedForAndIsFetchedAgainAfter() {
    var fail = true
    val pages = PagesAhead<String>(2, { if (it == "first") "1" else null }) { token ->
      if (token == "1" && fail) throw IOException("offline")
      token ?: "first"
    }
    pages.get(null)
    Thread.sleep(50)
    assertThrows(IOException::class.java) { pages.get("1") }
    fail = false
    assertEquals("1", pages.get("1"))
  }

  @Test
  fun closesLanesWhenGoogleSaysToSlowDownAndOpensThemAgain() {
    val lanes = Lanes(20)
    assertEquals(20, lanes.places)
    lanes.slowDown()
    // The others refused in the same moment are the same sign.
    repeat(5) { lanes.slowDown() }
    assertEquals(10, lanes.places)
    lanes.run(Priority.SHOW) {}
    lanes.slowDown()
    assertEquals(5, lanes.places)
    repeat(400) { lanes.run(Priority.SHOW) {} }
    assertEquals(20, lanes.places)
  }

  @Test
  fun neverClosesSoManyLanesThatNothingMoves() {
    val lanes = Lanes(20)
    repeat(10) {
      lanes.slowDown()
      lanes.run(Priority.AHEAD) {}
    }
    assertTrue(lanes.places >= 4)
  }

  @Test
  fun aVideoWhoseIndexIsAtItsEndIsFetchedAheadFromTheStart() {
    val big = ByteArray(32 * 1024 * 1024)
    val asked = Collections.synchronizedList(mutableListOf<Long>())
    val video = DriveReader("v", big.size.toLong(), null, Pieces(48, 64L * 1024 * 1024)) { _, range ->
      asked += range.first / (2 * 1024 * 1024)
      big.copyOfRange(range.first.toInt(), range.last.toInt() + 1)
    }
    video.read(big.size - 10L, 10, ByteArray(10))
    Thread.sleep(50)
    assertEquals(listOf(15L), asked.toList())
    video.read(0, 10, ByteArray(10))
    Thread.sleep(300)
    assertEquals(((0L..8L) + 15L).toSet(), asked.toSet())
  }
}
