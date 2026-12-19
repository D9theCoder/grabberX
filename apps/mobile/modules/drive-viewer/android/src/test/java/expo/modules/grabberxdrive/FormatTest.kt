package expo.modules.grabberxdrive

import java.io.File
import java.util.Base64
import org.json.JSONObject
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

/** Reads what the PC's own code wrote. The PC's phone-access.test.ts reads the same file. */
class FormatTest {
  private val fixture = JSONObject(File("../fixtures/format-v1.json").readText())
  private val file = fixture.getJSONObject("file")
  private val secret = fixture.getJSONObject("key").getString("secret").fromBase64()
  private val keyId = fixture.getJSONObject("key").getString("id").chunked(2).map { it.toInt(16).toByte() }.toByteArray()
  private val plain = file.getString("plain").fromBase64()
  private val sealed = file.getString("sealed").fromBase64()

  private fun fields(of: JSONObject) = of.keys().asSequence().associateWith { of.get(it).toString() }
  private fun url(text: String) = Base64.getUrlDecoder().decode(text)
  private fun opened(size: Long = file.getLong("size")) =
    SealedFile(secret, keyId, url(file.getString("salt")), size, file.getInt("blockBytes"), file.getInt("thumbBytes"))
  private fun part(range: LongRange, of: ByteArray = sealed) = of.copyOfRange(range.first.toInt(), range.last.toInt() + 1)

  private fun reader(from: ByteArray = sealed, pieces: Pieces = Pieces(24)) =
    DriveReader("id", plain.size.toLong(), opened(), pieces) { _, range -> part(range, from) }

  @Test
  fun opensBlocksAndThumbnail() {
    val one = opened()
    assertArrayEquals(plain, one.openBlocks(0, 2, part(one.rangeOf(0, 2))))
    assertArrayEquals(plain.copyOfRange(1024, 2048), one.openBlocks(1, 1, part(one.rangeOf(1, 1))))
    assertEquals(sealed.size.toLong() - 1, one.rangeOf(0, 2).last)
    assertArrayEquals(file.getString("thumbnail").fromBase64(), one.openThumbnail(part(one.thumbRange)))
  }

  @Test
  fun refusesChangedMovedAndCutBytes() {
    val one = opened()
    val changed = part(one.rangeOf(0, 2)).also { it[5] = (it[5] + 1).toByte() }
    assertThrows(DamagedException::class.java) { one.openBlocks(0, 2, changed) }
    assertThrows(DamagedException::class.java) { one.openBlocks(0, 0, part(one.rangeOf(1, 1))) }
    assertThrows(DamagedException::class.java) { one.openBlocks(0, 2, part(one.rangeOf(0, 1))) }
    val lying = opened(size = 2499)
    assertThrows(DamagedException::class.java) { lying.openBlocks(0, 0, part(lying.rangeOf(0, 0))) }
  }

  @Test
  fun opensRecords() {
    val record = openRecord(secret, url(file.getString("salt")), "file", url(file.getString("sealedRecord")))
    assertEquals(fields(file.getJSONObject("record")), fields(JSONObject(record)))
    val folder = fixture.getJSONObject("folder")
    assertEquals("alice", JSONObject(openRecord(secret, url(folder.getString("salt")), "folder", url(folder.getString("sealedRecord")))).getString("a"))
    assertThrows(DamagedException::class.java) { openRecord(secret, url(folder.getString("salt")), "file", url(folder.getString("sealedRecord"))) }
  }

  @Test
  fun opensTheAccessThePcSealed() {
    val grant = fixture.getJSONObject("grant")
    val box = grant.getJSONObject("sealed")
    fun open(data: ByteArray) =
      openGrant(grant.getString("privateKey").fromBase64(), grant.getString("publicKey").fromBase64(), box.getString("ephemeral").fromBase64(), box.getString("nonce").fromBase64(), data)
    val data = box.getString("data").fromBase64()
    val text = open(data)
    assertEquals(fields(grant.getJSONObject("payload")), fields(JSONObject(text)))
    val read = Grant(JSONObject(text))
    assertEquals("refresh", read.refreshToken)
    assertArrayEquals(secret, read.key(fixture.getJSONObject("key").getString("id")))
    assertThrows(DamagedException::class.java) { open(data.also { it[0] = (it[0] + 1).toByte() }) }
  }

  @Test
  fun makesAKeyPairThePcAccepts() {
    // A P-256 public key as SPKI is always 91 bytes; phone-access.ts takes no other curve.
    assertEquals(91, newKeyPair().public.encoded.size)
  }

  @Test
  fun readsAnyPartOfAFile() {
    val one = reader()
    for ((offset, length) in listOf(0 to 10, 1020 to 10, 0 to 2500, 2400 to 500, 2500 to 10, 3000 to 10)) {
      val target = ByteArray(length)
      val count = one.read(offset.toLong(), length, target)
      val expected = if (offset >= plain.size) ByteArray(0) else plain.copyOfRange(offset, minOf(offset + length, plain.size))
      assertEquals(expected.size, count)
      assertArrayEquals(expected, target.copyOf(count))
    }
  }

  @Test
  fun readsAPlainFileAcrossPiecesAndEachPieceOnce() {
    val big = ByteArray(2 * 1024 * 1024 + 77) { (it * 31).toByte() }
    val asked = java.util.Collections.synchronizedList(mutableListOf<LongRange>())
    val one = DriveReader("id", big.size.toLong(), null, Pieces(24)) { _, range ->
      asked += range
      part(range, big)
    }
    val target = ByteArray(big.size)
    assertEquals(big.size, one.read(0, big.size, target))
    assertArrayEquals(big, target)
    // Two-megabyte pieces: the first and the 77 bytes after it.
    assertEquals(2, asked.distinct().size)
    assertEquals(2, asked.size)
  }

  @Test
  fun triesAFailedPieceAgain() {
    var fail = true
    val one = DriveReader("id", plain.size.toLong(), opened(), Pieces(4)) { _, range ->
      if (fail) throw java.io.IOException("offline")
      part(range)
    }
    assertThrows(java.io.IOException::class.java) { one.read(0, 10, ByteArray(10)) }
    fail = false
    assertEquals(10, one.read(0, 10, ByteArray(10)))
  }
}
