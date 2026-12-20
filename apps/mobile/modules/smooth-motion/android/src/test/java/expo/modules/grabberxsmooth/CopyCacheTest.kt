package expo.modules.grabberxsmooth

import java.io.File
import java.io.IOException
import java.nio.file.Files
import java.util.Collections
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** The PC as far as a copy is concerned: one file, which may be made again under the same key. */
private class FakePc(var file: ByteArray, var tag: String = "v1") : CopyNetwork {
  val asked: MutableList<LongRange> = Collections.synchronizedList(mutableListOf())
  var identified = 0
  var away = false

  override fun identify(origin: CopyOrigin): CopyIdentity {
    if (away) throw IOException("Away")
    identified += 1
    return CopyIdentity(file.size.toLong(), tag)
  }

  override fun bytes(origin: CopyOrigin, range: LongRange, identity: CopyIdentity): ByteArray {
    if (away) throw IOException("Away")
    if (identity.size != file.size.toLong() || identity.tag != tag) throw CopyChangedException()
    asked += range
    return file.copyOfRange(range.first.toInt(), range.last.toInt() + 1)
  }
}

class CopyCacheTest {
  private val dir: File = Files.createTempDirectory("copies").toFile()
  private val origin = CopyOrigin("http://pc/m/api/smooth/file?key=k", mapOf("cookie" to "gather_m=t"), "k")
  private val piece = 1024L
  private val loose = CopyIdentity(8 * piece, "v1")

  @After
  fun clean() {
    dir.deleteRecursively()
  }

  private fun video(size: Int) = ByteArray(size) { (it * 31 + 7).toByte() }

  private fun session(pc: FakePc, store: CopyStore, ahead: Long = 0, threads: Int = 2) =
    CopySession(origin, store, pc, { ahead }, threads = threads, pieceBytes = piece, graceMs = 200)

  private fun readAll(session: CopySession, chunk: Int = 300): ByteArray {
    val out = ByteArray(session.size.toInt())
    val buffer = ByteArray(chunk)
    var at = 0
    while (at < out.size) {
      val got = session.read(at.toLong(), minOf(chunk, out.size - at), buffer)
      System.arraycopy(buffer, 0, out, at, got)
      at += got
    }
    return out
  }

  @Test
  fun readsTheCopyAndKeepsItForTheNextPlay() {
    val pc = FakePc(video(5000))
    val store = CopyStore(dir) { 1L shl 30 }
    val first = session(pc, store)
    first.open()
    assertArrayEquals(pc.file, readAll(first))
    first.release()
    // Each piece once, the last one short.
    assertEquals(listOf(0L..1023L, 1024L..2047L, 2048L..3071L, 3072L..4095L, 4096L..4999L), pc.asked.sortedBy { it.first })

    pc.asked.clear()
    val again = session(pc, store)
    again.open()
    assertArrayEquals(pc.file, readAll(again, chunk = 777))
    assertEquals(emptyList<LongRange>(), pc.asked.toList())
  }

  @Test
  fun asksWhichVersionAgainWhenAPlayStartsAfreshButNotOnAJump() {
    val pc = FakePc(video(3000))
    val playing = CopySession(origin, CopyStore(dir) { 1L shl 30 }, pc, { 0 }, threads = 1, pieceBytes = piece, graceMs = 200, freshMs = 0)
    playing.open()
    playing.release()
    // The player opens the copy again on a jump, while fetching ahead goes on.
    playing.open()
    assertEquals(1, pc.identified)
    playing.release()
    Thread.sleep(500)
    playing.open()
    assertEquals(2, pc.identified)
    playing.release()
  }

  @Test
  fun fetchesAheadOfWhereItReadsAsFarAsItMayAndNoFurther() {
    val pc = FakePc(video(20 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    val playing = session(pc, store, ahead = 6 * piece, threads = 3)
    playing.open()
    playing.read(0, 10, ByteArray(10))
    Thread.sleep(300)
    // The piece read and the five after it: six pieces' worth from where it reads.
    assertEquals((0L until 6L).toSet(), pc.asked.map { it.first / piece }.toSet())
    playing.read(4 * piece, 10, ByteArray(10))
    Thread.sleep(300)
    assertEquals((0L until 10L).toSet(), pc.asked.map { it.first / piece }.toSet())
    assertEquals(pc.asked.size, pc.asked.toSet().size)
    playing.release()
  }

  @Test
  fun stopsFetchingAheadAWhileAfterItIsLetGo() {
    val pc = FakePc(video(200 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    val playing = CopySession(origin, store, pc, { 4 * piece }, threads = 2, pieceBytes = piece, graceMs = 100)
    playing.open()
    playing.read(0, 10, ByteArray(10))
    playing.release()
    Thread.sleep(400)
    val before = pc.asked.size
    Thread.sleep(300)
    assertEquals(before, pc.asked.size)
    assertTrue(before <= 4)
  }

  @Test
  fun warmingFetchesOnlyTheStartAndOpeningRightAfterAsksNothingAgain() {
    val pc = FakePc(video(20 * 1024))
    val playing = session(pc, CopyStore(dir) { 1L shl 30 })
    playing.warm(2)
    assertEquals(listOf(0L, 1024L), pc.asked.map { it.first }.sorted())
    playing.open()
    assertEquals(1, pc.identified)
    playing.read(0, 2048, ByteArray(2048))
    assertEquals(2, pc.asked.size)
    playing.release()
  }

  @Test
  fun aCopyMadeAgainUnderTheSameKeyThrowsTheOldPiecesAway() {
    val pc = FakePc(video(3000))
    val store = CopyStore(dir) { 1L shl 30 }
    val first = session(pc, store)
    first.open()
    readAll(first)
    first.release()

    pc.file = ByteArray(3000) { 1 }
    pc.tag = "v2"
    pc.asked.clear()
    val again = session(pc, store)
    again.open()
    assertArrayEquals(pc.file, readAll(again))
    assertEquals(3, pc.asked.size)
  }

  @Test
  fun aCopyThatChangesWhileItPlaysFailsTheReadAndIsAskedAboutAgainOnTheNextOpening() {
    val pc = FakePc(video(3000))
    val store = CopyStore(dir) { 1L shl 30 }
    val playing = session(pc, store)
    playing.open()
    playing.read(0, 10, ByteArray(10))
    pc.file = video(4000)
    pc.tag = "v2"
    assertThrows(IOException::class.java) { playing.read(2048, 10, ByteArray(10)) }
    playing.release()
    playing.open()
    assertEquals(4000L, playing.size)
    assertEquals(2, pc.identified)
    assertArrayEquals(pc.file, readAll(playing))
  }

  @Test
  fun staysUnderItsLimitButKeepsWhatIsAboutToPlay() {
    val store = CopyStore(dir) { 3 * piece }
    val keep = { file: File -> file.name == "0" }
    for (index in 0L until 8L) {
      store.put("a", loose, index, ByteArray(piece.toInt()), 0, keep)
      File(store.folderOf("a"), index.toString()).setLastModified(1_000_000L + index * 1000)
    }
    store.prune(keep)
    val left = store.folderOf("a").listFiles()!!.map { it.name }.filter { it != "id" }.toSet()
    assertEquals(setOf("0", "6", "7"), left)
  }

  @Test
  fun aCopyCachedByChoicePlaysWithoutThePc() {
    val pc = FakePc(video(5000))
    val store = CopyStore(dir) { 1L shl 30 }
    val told = Collections.synchronizedList(mutableListOf<Long>())
    session(pc, store).cache({ true }) { done, size ->
      told += done
      assertEquals(5000L, size)
    }
    assertEquals(5000L, told.max())
    assertEquals(5, pc.asked.size)
    assertEquals(listOf("k"), store.pinnedKeys())

    pc.away = true
    pc.identified = 0
    val playing = session(pc, store)
    playing.open()
    assertArrayEquals(pc.file, readAll(playing))
    playing.release()
    assertEquals(0, pc.identified)
    assertEquals(5, pc.asked.size)

    val out = File(dir, "out.mp4")
    store.export("k", store.identityOf("k")!!, piece, out)
    assertArrayEquals(pc.file, out.readBytes())
  }

  @Test
  fun aCopyPlayedInFullBeforeStillPlaysWhenThePcIsGone() {
    val pc = FakePc(video(3000))
    val store = CopyStore(dir) { 1L shl 30 }
    val first = session(pc, store)
    first.open()
    readAll(first)
    first.release()
    pc.away = true
    val again = session(pc, store)
    again.open()
    assertArrayEquals(pc.file, readAll(again))
    again.release()
    // With nothing of it here there is nothing to play.
    assertThrows(IOException::class.java) { CopySession(CopyOrigin("u", emptyMap(), "other"), store, pc, { 0 }).open() }
  }

  @Test
  fun cachingGoesOnFromWhatIsHereAndHoldsNothingWhenItFailsOrIsCancelled() {
    val pc = FakePc(video(8 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    val playing = session(pc, store, threads = 1)
    playing.warm(2)
    var pieces = 0
    playing.cache({ pieces < 4 }) { _, _ -> pieces += 1 }
    assertEquals(emptyList<String>(), store.pinnedKeys())
    assertEquals(4, pc.asked.size)

    pc.away = true
    assertThrows(IOException::class.java) { playing.cache({ true }) { _, _ -> } }
    assertEquals(emptyList<String>(), store.pinnedKeys())

    pc.away = false
    playing.cache({ true }) { _, _ -> }
    assertEquals(8, pc.asked.size)
    assertEquals(listOf("k"), store.pinnedKeys())
  }

  @Test
  fun aCachedCopyOutlivesPruningAndOneThatCannotFitIsRefused() {
    val pc = FakePc(video(3 * 1024))
    val store = CopyStore(dir) { 4 * piece }
    session(pc, store).cache({ true }) { _, _ -> }
    for (index in 0L until 6L) store.put("a", loose, index, ByteArray(piece.toInt()), 0) { false }
    store.prune()
    assertTrue(store.complete("k", store.identityOf("k")!!, piece))
    assertTrue(store.bytesOf("a") <= piece)
    val other = CopySession(CopyOrigin("u", emptyMap(), "other"), store, pc, { 0 }, pieceBytes = piece)
    assertThrows(CopyTooBigException::class.java) { other.cache({ true }) { _, _ -> } }

    store.drop("k")
    assertEquals(0L, store.bytesOf("k"))
    other.cache({ true }) { _, _ -> }
    assertEquals(listOf("other"), store.pinnedKeys())
  }

  @Test
  fun aPieceThatArrivesAfterItsCopyWasDroppedIsNotKept() {
    val store = CopyStore(dir) { 1L shl 30 }
    store.claim("k", loose)
    val before = store.dropsOf("k")
    store.put("k", loose, 0, ByteArray(piece.toInt()), before) { false }
    assertEquals(piece, store.bytesOf("k"))
    store.drop("k")
    store.put("k", loose, 1, ByteArray(piece.toInt()), before) { false }
    assertEquals(0L, store.bytes())

    // Nor one that outlived unpairing, nor one of a version that was replaced meanwhile.
    val later = store.dropsOf("k")
    store.clear()
    store.put("k", loose, 1, ByteArray(piece.toInt()), later) { false }
    assertEquals(0L, store.bytes())
    store.claim("k", CopyIdentity(8 * piece, "v2"))
    store.put("k", loose, 1, ByteArray(piece.toInt()), store.dropsOf("k")) { false }
    assertEquals(0L, store.bytesOf("k"))
  }

  @Test
  fun droppingACopyWhileItIsCachedLeavesNothingAndItPlaysAgainAfterwards() {
    val pc = FakePc(video(8 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    val playing = session(pc, store)
    var wanted = true
    playing.cache({ wanted }) { _, _ ->
      if (wanted) {
        wanted = false
        store.drop("k")
      }
    }
    assertEquals(0L, store.bytes())
    playing.open()
    assertArrayEquals(pc.file, readAll(playing))
    playing.release()
    assertTrue(store.identityOf("k") != null)
  }

  @Test
  fun aCopyPlaysOnAfterEverythingWasCleared() {
    val pc = FakePc(video(5000))
    val store = CopyStore(dir) { 1L shl 30 }
    val playing = session(pc, store)
    playing.open()
    playing.read(0, 300, ByteArray(300))
    store.pin("k", 5000)
    assertTrue(store.pinnedSize() > 0)
    store.clear()
    assertEquals(0L, store.bytes())
    assertEquals(0L, store.pinnedSize())
    assertArrayEquals(pc.file, readAll(playing))
    playing.release()
  }

  @Test
  fun copiesKeptByChoiceLeaveRoomForOthersToPlay() {
    val store = CopyStore(dir) { 8 * piece }
    val pc = FakePc(video(7 * 1024))
    assertThrows(CopyTooBigException::class.java) { session(pc, store).cache({ true }) { _, _ -> } }
    pc.file = video(6 * 1024)
    pc.tag = "v2"
    session(pc, store).cache({ true }) { _, _ -> }
    assertEquals(2 * piece, store.room())
    store.drop("k")
    assertEquals(8 * piece, store.room())
  }

  @Test
  fun aStartAfterTheAppWasKilledTakesAwayWhatWasHalfDone() {
    val pc = FakePc(video(3 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    session(pc, store).cache({ true }) { _, _ -> }
    store.claim("half", loose)
    store.pin("half", loose.size)
    store.put("half", loose, 0, ByteArray(piece.toInt()), 0) { false }
    File(store.folderOf("half"), "piece1.part").writeBytes(ByteArray(10))
    File(dir, "stray").mkdirs()
    File(dir, "stray/4").writeBytes(ByteArray(10))

    val again = CopyStore(dir) { 1L shl 30 }
    again.tidy(piece)
    assertEquals(listOf("k"), again.pinnedKeys())
    assertEquals(piece, again.bytesOf("half"))
    assertTrue(!File(dir, "stray").exists())
    assertEquals(emptyList<String>(), dir.walkTopDown().map { it.name }.filter { it.endsWith(".part") }.toList())
  }

  @Test
  fun nothingIsFetchedOnceThePhoneIsUnpaired() {
    val pc = FakePc(video(3000))
    val store = CopyStore(dir) { 1L shl 30 }
    val sessions = CopySessions(store, pc) { 0 }
    val playing = sessions.session(sessions.register(origin))!!
    playing.open()
    sessions.clear()
    store.clear()
    assertThrows(IOException::class.java) { playing.read(0, 10, ByteArray(10)) }
    assertEquals(0L, store.bytes())
  }

  @Test
  fun theSameCopyGetsTheSameNameAndTheNewestSignIn() {
    val pc = FakePc(video(10))
    val sessions = CopySessions(CopyStore(dir) { 1L shl 30 }, pc) { 0 }
    val name = sessions.register(origin)
    assertEquals(name, sessions.register(CopyOrigin("http://other/m/api/smooth/file?key=k", mapOf("cookie" to "gather_m=u"), "k")))
    assertEquals("http://other/m/api/smooth/file?key=k", sessions.session(name)!!.origin.url)
    assertTrue(name != sessions.register(CopyOrigin(origin.url, origin.headers, "k2")))
  }

  private fun other(key: String, pc: FakePc, store: CopyStore) =
    CopySession(CopyOrigin("http://pc/$key", emptyMap(), key), store, pc, { 0 }, threads = 2, pieceBytes = piece, graceMs = 200)

  @Test
  fun aPlayedCopyIsFetchedWholeFromWhatPlayingBroughtAndPlaysWithoutThePc() {
    val pc = FakePc(video(8 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    val playing = session(pc, store)
    playing.warm(3)
    assertEquals(3, pc.asked.size)
    assertTrue(playing.keepPlayed({ true }, 1L shl 30))
    // Only the pieces that playing hadn't brought.
    assertEquals(8, pc.asked.size)
    assertEquals(listOf("k"), store.playedKeys())
    assertEquals(emptyList<String>(), store.pinnedKeys())
    assertEquals(8 * piece, store.playedSize())
    // Apart from the copies under the limit.
    assertEquals(0L, store.bytes())

    pc.away = true
    val away = session(pc, store)
    away.open()
    assertArrayEquals(pc.file, readAll(away))
  }

  @Test
  fun playedCopiesHaveTheirOwnLimitAndTheOnePlayedLongestAgoGoesFirst() {
    val pc = FakePc(video(4 * 1024))
    val store = CopyStore(dir) { 2 * piece }
    val most = 8 * piece
    assertTrue(other("a", pc, store).keepPlayed({ true }, most))
    File(store.folderOf("a"), "played").setLastModified(1_000)
    assertTrue(other("b", pc, store).keepPlayed({ true }, most))
    File(store.folderOf("b"), "played").setLastModified(2_000)
    // The streaming limit (2 pieces) doesn't reach them.
    for (index in 0L until 4L) store.put("loose", loose, index, ByteArray(piece.toInt()), store.dropsOf("loose")) { false }
    store.prune()
    assertEquals(listOf("a", "b"), store.playedKeys().sorted())
    assertTrue(store.bytesOf("loose") <= 2 * piece)

    // Playing "a" again makes "b" the one played longest ago.
    val again = other("a", pc, store)
    again.open()
    again.release()
    assertTrue(other("c", pc, store).keepPlayed({ true }, most))
    assertEquals(listOf("a", "c"), store.playedKeys().sorted())
    assertEquals(0L, store.bytesOf("b"))
  }

  @Test
  fun aCopyCachedOnPurposeIsNeverOneOfThePlayedOnes() {
    val pc = FakePc(video(4 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    assertTrue(session(pc, store).keepPlayed({ true }, 1L shl 30))
    // Caching it on purpose takes it out of the played ones, with nothing fetched again.
    pc.asked.clear()
    session(pc, store).cache({ true }) { _, _ -> }
    assertEquals(emptyList<LongRange>(), pc.asked.toList())
    assertEquals(listOf("k"), store.pinnedKeys())
    assertEquals(emptyList<String>(), store.playedKeys())
    store.prunePlayed(0)
    store.dropPlayed()
    assertTrue(store.complete("k", store.identityOf("k")!!, piece))
    // Played again, it stays a pinned copy.
    assertTrue(!session(pc, store).keepPlayed({ true }, 1L shl 30))
    assertEquals(emptyList<String>(), store.playedKeys())
  }

  @Test
  fun aCopyTooBigForThePlayedLimitOrStoppedIsNotKeptAsPlayed() {
    val pc = FakePc(video(8 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    assertTrue(!session(pc, store).keepPlayed({ true }, 4 * piece))
    assertEquals(emptyList<String>(), store.playedKeys())
    var pieces = 0
    val stopped = CopySession(origin, store, pc, { 0 }, threads = 1, pieceBytes = piece, graceMs = 200)
    assertTrue(!stopped.keepPlayed({ pieces++ < 3 }, 1L shl 30))
    // What came goes back among the others.
    assertEquals(emptyList<String>(), store.playedKeys())
    assertTrue(store.bytes() > 0)
  }

  @Test
  fun clearingTheOtherCopiesLeavesThePlayedOnesAndTheirOwnClearLeavesTheRest() {
    val pc = FakePc(video(4 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    assertTrue(other("a", pc, store).keepPlayed({ true }, 1L shl 30))
    other("b", pc, store).cache({ true }) { _, _ -> }
    store.put("loose", loose, 0, ByteArray(piece.toInt()), store.dropsOf("loose")) { false }
    store.clear(keepPlayed = true)
    assertEquals(listOf("a"), store.playedKeys())
    assertEquals(emptyList<String>(), store.pinnedKeys())

    other("b", pc, store).cache({ true }) { _, _ -> }
    store.dropPlayed()
    assertEquals(emptyList<String>(), store.playedKeys())
    assertEquals(listOf("b"), store.pinnedKeys())
    store.clear()
    assertEquals(0L, store.bytes())
  }

  @Test
  fun aPlayedCopyLeftHalfFetchedWhenTheAppWasKilledGoesBackAmongTheOthers() {
    val pc = FakePc(video(8 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    session(pc, store).warm(2)
    store.markPlayed("k")
    store.tidy(piece)
    assertEquals(emptyList<String>(), store.playedKeys())
    assertEquals(2 * piece, store.bytesOf("k"))
  }

  @Test
  fun clearingTheOtherCopiesLetsAPlayedCopyBeingFetchedGoOn() {
    val store = CopyStore(dir) { 1L shl 30 }
    store.claim("p", loose)
    store.markPlayed("p")
    val playedDrops = store.dropsOf("p")
    store.claim("o", loose)
    val otherDrops = store.dropsOf("o")
    store.clear(keepPlayed = true)
    store.put("p", loose, 0, ByteArray(piece.toInt()), playedDrops) { false }
    store.put("o", loose, 0, ByteArray(piece.toInt()), otherDrops) { false }
    assertEquals(piece, store.bytesOf("p"))
    assertEquals(0L, store.bytesOf("o"))
    // Clearing everything still refuses it.
    store.clear()
    store.put("p", loose, 1, ByteArray(piece.toInt()), playedDrops) { false }
    assertEquals(0L, store.bytesOf("p"))
  }

  @Test
  fun aPlayedCopyBeingFetchedWholeSurvivesTheOthersBeingCleared() {
    val pc = FakePc(video(8 * 1024))
    val store = CopyStore(dir) { 1L shl 30 }
    var cleared = false
    val playing = CopySession(origin, store, pc, { 0 }, threads = 1, pieceBytes = piece, graceMs = 200)
    assertTrue(
      playing.keepPlayed({
        if (!cleared && store.bytesOf("k") >= 3 * piece) {
          cleared = true
          store.clear(keepPlayed = true)
        }
        true
      }, 1L shl 30),
    )
    assertTrue(cleared)
    assertEquals(listOf("k"), store.playedKeys())
    assertTrue(store.complete("k", store.identityOf("k")!!, piece))
  }
}
