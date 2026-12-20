package expo.modules.grabberxdrive

import java.io.File
import java.nio.file.Files
import java.util.Base64
import java.util.Collections
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReaderTest {
  private val fixture = JSONObject(File("../fixtures/format-v1.json").readText())
  private val file = fixture.getJSONObject("file")
  private val secret = fixture.getJSONObject("key").getString("secret").fromBase64()
  private val keyId = fixture.getJSONObject("key").getString("id").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
  private val plain = file.getString("plain").fromBase64()
  private val sealed = file.getString("sealed").fromBase64()
  private val dir = Files.createTempDirectory("pieces").toFile()

  private fun opened() =
    SealedFile(secret, keyId, Base64.getUrlDecoder().decode(file.getString("salt")), file.getLong("size"), file.getInt("blockBytes"), file.getInt("thumbBytes"))
  private fun part(range: LongRange, of: ByteArray) = of.copyOfRange(range.first.toInt(), range.last.toInt() + 1)

  @After
  fun clean() {
    dir.deleteRecursively()
  }

  @Test
  fun readsAPhotoInOneRequest() {
    val big = ByteArray(5 * 1024 * 1024 + 3) { (it * 7).toByte() }
    val asked = Collections.synchronizedList(mutableListOf<LongRange>())
    val photo = DriveReader("p", big.size.toLong(), null, Pieces(24), whole = true) { _, range -> asked += range; part(range, big) }
    val target = ByteArray(big.size)
    val chunk = ByteArray(64 * 1024)
    var at = 0
    while (at < big.size) {
      val count = photo.read(at.toLong(), minOf(chunk.size, big.size - at), chunk)
      System.arraycopy(chunk, 0, target, at, count)
      at += count
    }
    assertArrayEquals(big, target)
    assertEquals(listOf(0L until big.size.toLong()), asked.toList())
  }

  @Test
  fun readsEightPiecesAheadOnceItReadsInOrder() {
    val big = ByteArray(32 * 1024 * 1024) { it.toByte() }
    val asked = Collections.synchronizedList(mutableListOf<Long>())
    val video = DriveReader("v", big.size.toLong(), null, Pieces(24)) { _, range -> asked += range.first / (2 * 1024 * 1024); part(range, big) }
    val chunk = ByteArray(2 * 1024 * 1024)
    for (piece in 0 until 2) video.read(piece * 2L * 1024 * 1024, chunk.size, chunk)
    Thread.sleep(300)
    // After the second piece in order, the next eight have been asked for, and no further.
    assertEquals((0L..9L).toSet(), asked.toSet())
    assertEquals(asked.size, asked.toSet().size)
  }

  @Test
  fun aJumpFetchesNothingAhead() {
    val big = ByteArray(16 * 1024 * 1024)
    val asked = Collections.synchronizedList(mutableListOf<Long>())
    val video = DriveReader("v", big.size.toLong(), null, Pieces(24)) { _, range -> asked += range.first; part(range, big) }
    video.read(10L * 1024 * 1024, 10, ByteArray(10))
    Thread.sleep(200)
    assertEquals(listOf(10L * 1024 * 1024), asked.toList())
  }

  @Test
  fun keepsPiecesOnDiskStillEncryptedAndReadsThemWithoutDrive() {
    val store = PieceStore(dir) { 1L shl 30 }
    var fetched = 0
    fun reader() = DriveReader("s", plain.size.toLong(), opened(), Pieces(24), store) { _, range -> fetched += 1; part(range, sealed) }
    val first = ByteArray(plain.size)
    reader().read(0, plain.size, first)
    assertArrayEquals(plain, first)
    assertEquals(1, fetched)
    val kept = dir.listFiles()!!.filterNot { it.name.endsWith(".part") }
    assertEquals(1, kept.size)
    assertFalse(String(kept[0].readBytes(), Charsets.ISO_8859_1).contains(String(plain, Charsets.ISO_8859_1)))
    // A new reader, as after the app restarted, opens it from disk.
    val again = ByteArray(plain.size)
    reader().read(0, plain.size, again)
    assertArrayEquals(plain, again)
    assertEquals(1, fetched)
  }

  @Test
  fun aCopyToKeepReadsTheStoreButAddsNothingToIt() {
    val store = PieceStore(dir) { 1L shl 30 }
    var fetched = 0
    val copy = DriveReader("s", plain.size.toLong(), opened(), Pieces(24), store, saveToStore = false) { _, range -> fetched += 1; part(range, sealed) }
    val target = ByteArray(plain.size)
    copy.read(0, plain.size, target)
    assertArrayEquals(plain, target)
    assertEquals(1, fetched)
    assertEquals(0, dir.listFiles()!!.count { !it.name.endsWith(".part") })
    // What a viewer stored is used by a copy, with nothing fetched again.
    DriveReader("s", plain.size.toLong(), opened(), Pieces(24), store) { _, range -> fetched += 1; part(range, sealed) }.read(0, plain.size, ByteArray(plain.size))
    assertEquals(2, fetched)
    DriveReader("s", plain.size.toLong(), opened(), Pieces(24), store, saveToStore = false) { _, range -> fetched += 1; part(range, sealed) }.read(0, plain.size, ByteArray(plain.size))
    assertEquals(2, fetched)
  }

  @Test
  fun fetchesAgainWhatWasDamagedOnDisk() {
    val store = PieceStore(dir) { 1L shl 30 }
    var fetched = 0
    fun reader() = DriveReader("s", plain.size.toLong(), opened(), Pieces(24), store) { _, range -> fetched += 1; part(range, sealed) }
    reader().read(0, 10, ByteArray(10))
    dir.listFiles()!!.forEach { kept -> kept.writeBytes(kept.readBytes().also { it[it.size / 2] = (it[it.size / 2] + 1).toByte() }) }
    val target = ByteArray(plain.size)
    reader().read(0, plain.size, target)
    assertArrayEquals(plain, target)
    assertEquals(2, fetched)
  }

  @Test
  fun theStoreLetsTheLongestUnusedGo() {
    val store = PieceStore(dir) { 250 }
    store.put("a", ByteArray(100))
    File(dir.listFiles()!!.single().path).setLastModified(1_000)
    store.put("b", ByteArray(100))
    Thread.sleep(20)
    store.get("a")
    store.put("c", ByteArray(100))
    store.prune()
    assertTrue(store.get("a") != null)
    assertEquals(null, store.get("b"))
    assertTrue(store.get("c") != null)
  }

  @Test
  fun aLowerLimitAppliesAtTheNextTidy() {
    var limit = 1_000L
    val store = PieceStore(dir) { limit }
    for (index in 0 until 4) {
      store.put("k$index", ByteArray(100))
      dir.listFiles()!!.filter { it.lastModified() > 100_000 }.forEach { it.setLastModified(1_000L * (index + 1)) }
    }
    assertEquals(400L, store.bytes())
    limit = 200
    store.prune()
    assertEquals(200L, store.bytes())
    assertEquals(null, store.get("k0"))
    assertTrue(store.get("k3") != null)
  }

  @Test
  fun clearingLeavesAPieceBeingWrittenAndTheStoreWorking() {
    val store = PieceStore(dir) { 1L shl 30 }
    store.put("a", ByteArray(100))
    val writing = File(dir, "piece1.part").apply { writeBytes(ByteArray(10)) }
    val abandoned = File(dir, "piece2.part").apply { writeBytes(ByteArray(10)); setLastModified(1_000) }
    store.empty()
    assertEquals(null, store.get("a"))
    assertTrue(writing.exists())
    assertFalse(abandoned.exists())
    store.put("b", ByteArray(100))
    assertTrue(store.get("b") != null)
  }

  @Test
  fun memoryKeepsToItsBudget() {
    val pieces = Pieces(24, budget = 250)
    var fetched = 0
    repeat(3) { index -> pieces.get("k$index") { fetched += 1; ByteArray(100) } }
    pieces.get("k0") { fetched += 1; ByteArray(100) }
    // k0 was the longest unused when the third came, so it had to be fetched again.
    assertEquals(4, fetched)
  }
}
