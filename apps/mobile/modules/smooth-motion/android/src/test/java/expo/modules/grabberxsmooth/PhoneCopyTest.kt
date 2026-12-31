package expo.modules.grabberxsmooth

import java.io.File
import java.io.IOException
import java.nio.file.Files
import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Never reached: a copy this phone made plays from its own pieces. */
private object NoPc : CopyNetwork {
  override fun identify(origin: CopyOrigin): CopyIdentity = throw IOException("No PC")

  override fun bytes(origin: CopyOrigin, range: LongRange, identity: CopyIdentity): ByteArray = throw IOException("No PC")
}

/** Smooth copies this phone makes itself, as the store keeps them, and when one may be made. */
class PhoneCopyTest {
  private val root: File = Files.createTempDirectory("phone-copies").toFile()
  private val dir = File(root, "smooth-copies")
  private val piece = 1024L
  private val key = "phone|acct|clips/a.mp4|v1"

  @After
  fun clean() {
    root.deleteRecursively()
  }

  private fun video(size: Int) = ByteArray(size) { (it * 13 + 5).toByte() }

  private fun made(bytes: ByteArray): File = File(root, "made-${System.nanoTime()}.mp4").apply { writeBytes(bytes) }

  private fun readAll(session: CopySession): ByteArray {
    val out = ByteArray(session.size.toInt())
    val buffer = ByteArray(700)
    var at = 0
    while (at < out.size) {
      val got = session.read(at.toLong(), minOf(buffer.size, out.size - at), buffer)
      System.arraycopy(buffer, 0, out, at, got)
      at += got
    }
    return out
  }

  @Test
  fun aCopyMadeHereIsKeptAsAPlayedOneAndPlaysWithoutThePc() {
    val store = CopyStore(dir) { 64 * piece }
    val bytes = video((3.5 * piece).toInt())
    val file = made(bytes)
    assertTrue(store.adopt(key, file, "phone-1", piece))
    assertFalse("The made file is used up", file.exists())
    assertTrue(store.played(key))
    assertFalse(store.pinned(key))
    assertEquals(listOf(key), store.playedKeys())
    val identity = store.identityOf(key)!!
    assertEquals(bytes.size.toLong(), identity.size)
    assertEquals("phone-1", identity.tag)
    assertTrue(store.complete(key, identity, piece))
    assertEquals(bytes.size.toLong(), store.playedSize())
    // Counted with the played ones, not under the other smooth videos' limit.
    assertEquals(0L, store.bytes())
    assertFalse("No staging folder is left", File(root, "smooth-copies-adopting").exists())

    val session = CopySession(CopyOrigin("", emptyMap(), key), store, NoPc, { 0L }, threads = 1, pieceBytes = piece, graceMs = 50)
    session.open()
    assertArrayEquals(bytes, readAll(session))
    session.release()
  }

  @Test
  fun aNewCopyReplacesTheOldOneUnlessThatOneIsCachedOnPurpose() {
    val store = CopyStore(dir) { 64 * piece }
    assertTrue(store.adopt(key, made(video(2 * piece.toInt())), "phone-1", piece))
    val newer = video(3 * piece.toInt() + 10)
    assertTrue(store.adopt(key, made(newer), "phone-2", piece))
    assertEquals("phone-2", store.identityOf(key)!!.tag)
    assertEquals(newer.size.toLong(), store.bytesOf(key))

    store.pin(key, store.identityOf(key)!!.size)
    val refused = made(video(piece.toInt()))
    assertFalse(store.adopt(key, refused, "phone-3", piece))
    assertFalse(refused.exists())
    assertEquals("phone-2", store.identityOf(key)!!.tag)
    assertTrue(store.pinned(key))
  }

  @Test
  fun theOnesPlayedLongestAgoMakeRoomWhetherThePcOrThePhoneMadeThem() {
    val store = CopyStore(dir) { 64 * piece }
    assertTrue(store.adopt("old", made(video(2 * piece.toInt())), "phone-1", piece))
    File(store.folderOf("old"), "played").setLastModified(1_000)
    assertTrue(store.adopt(key, made(video(2 * piece.toInt())), "phone-2", piece))
    assertEquals(listOf("old"), store.prunePlayed(3 * piece, spare = key))
    assertEquals(listOf(key), store.playedKeys())
  }

  @Test
  fun aClearOfThePlayedOnesWhileACopyIsTakenInTakesItToo() {
    val store = CopyStore(dir) { 64 * piece }
    // A clear between the start and the end of taking it in: here, before the made file is split.
    val file = object : File(made(video(2 * piece.toInt())).path) {
      override fun length(): Long {
        store.dropPlayed()
        return super.length()
      }
    }
    assertFalse(store.adopt(key, file, "phone-1", piece))
    assertNull(store.identityOf(key))
    assertTrue(store.playedKeys().isEmpty())
  }

  @Test
  fun clearingTheOtherSmoothVideosWhileACopyIsTakenInLeavesIt() {
    val store = CopyStore(dir) { 64 * piece }
    val bytes = video(2 * piece.toInt())
    val file = object : File(made(bytes).path) {
      override fun length(): Long {
        store.clear(keepPlayed = true)
        return super.length()
      }
    }
    assertTrue(store.adopt(key, file, "phone-1", piece))
    assertTrue(store.played(key))
    assertEquals(bytes.size.toLong(), store.bytesOf(key))
  }

  @Test
  fun unpairingWhileACopyIsTakenInTakesItToo() {
    val store = CopyStore(dir) { 64 * piece }
    val file = object : File(made(video(2 * piece.toInt())).path) {
      override fun length(): Long {
        store.clear()
        return super.length()
      }
    }
    assertFalse(store.adopt(key, file, "phone-1", piece))
    assertNull(store.identityOf(key))
  }

  @Test
  fun aCopyLeftHalfTakenInWhenTheAppWasKilledIsTidiedAway() {
    val staging = File(root, "smooth-copies-adopting").apply { mkdirs() }
    File(staging, "0").writeBytes(video(10))
    CopyStore(dir) { 64 * piece }.tidy(piece)
    assertFalse(staging.exists())
  }

  @Test
  fun aCopyWaitsForTheScreenThenTheChargerThenTheNetworkThenTheHeat() {
    assertEquals(ExportOutcome.BUSY, exportBlocker(chargingOnly = true, pluggedIn = false, smoothingForScreen = true, hot = true))
    assertEquals(ExportOutcome.CHARGER, exportBlocker(chargingOnly = true, pluggedIn = false, smoothingForScreen = false, hot = true))
    assertEquals(ExportOutcome.CHARGER, exportBlocker(chargingOnly = true, pluggedIn = null, smoothingForScreen = false, hot = false))
    assertEquals(ExportOutcome.HOT, exportBlocker(chargingOnly = true, pluggedIn = true, smoothingForScreen = false, hot = true))
    assertNull(exportBlocker(chargingOnly = true, pluggedIn = true, smoothingForScreen = false, hot = false))
    // "Always" doesn't ask about the charger.
    assertNull(exportBlocker(chargingOnly = false, pluggedIn = false, smoothingForScreen = false, hot = false))
    // "Download over" Wi-Fi only, for an original read over the network.
    assertEquals(ExportOutcome.WIFI, exportBlocker(chargingOnly = false, pluggedIn = true, smoothingForScreen = false, hot = false, unmeteredOnly = true, metered = true))
    assertEquals(ExportOutcome.WIFI, exportBlocker(chargingOnly = false, pluggedIn = true, smoothingForScreen = false, hot = false, unmeteredOnly = true, metered = null))
    assertNull(exportBlocker(chargingOnly = false, pluggedIn = true, smoothingForScreen = false, hot = false, unmeteredOnly = true, metered = false))
    assertNull(exportBlocker(chargingOnly = false, pluggedIn = true, smoothingForScreen = false, hot = false, unmeteredOnly = false, metered = true))
  }

  @Test
  fun anEngineHeldForTheScreenIsCountedUntilItIsLetGo() {
    assertFalse(ScreenEngines.any())
    ScreenEngines.opened()
    ScreenEngines.opened()
    ScreenEngines.closed()
    assertTrue(ScreenEngines.any())
    ScreenEngines.closed()
    ScreenEngines.closed()
    assertFalse("Never below none", ScreenEngines.any())
    ScreenEngines.opened()
    assertTrue(ScreenEngines.any())
    ScreenEngines.closed()
  }

  private fun options(target: Int, engine: String = "svpflow") = SmoothOptions().apply {
    this.target = target
    this.engine = engine
    if (engine == "lsfg") lsfgShaders = "/shaders.bin"
    maxFps = 480.0
  }

  @Test
  fun aCopyIsMadeOnlyWhenSmoothingAddsFrames() {
    val thirty = Rate(30, 1)
    val sixty = Rate(60, 1)
    assertTrue(worthSmoothing(options(60), thirty, 120f))
    assertFalse(worthSmoothing(options(60), sixty, 120f))
    assertTrue(worthSmoothing(options(120), sixty, 120f))
    // The screen's rate caps a target above it.
    assertFalse(worthSmoothing(options(120), sixty, 60f))
    // "Double" only while twice the video fits the screen.
    assertTrue(worthSmoothing(options(0), thirty, 60f))
    assertFalse(worthSmoothing(options(0), sixty, 60f))
    assertTrue(worthSmoothing(options(60, "lsfg"), thirty, 120f))
    assertFalse(worthSmoothing(options(60, "lsfg"), sixty, 120f))
    assertTrue(worthSmoothing(options(60, "rife4"), thirty, 120f))
    assertFalse(worthSmoothing(options(60, "rife4"), sixty, 120f))
    assertEquals(60.0, wantedFps(options(0), thirty, 120f), 1e-9)
    assertEquals(90.0, wantedFps(options(120), thirty, 90f), 1e-9)
  }

  @Test
  fun theSizeAndBitrateFollowTheSmoothedPicture() {
    assertEquals(1080, workShortSide(3840, 2160, 1080))
    assertEquals(1080, workShortSide(2160, 3840, 1080))
    assertEquals(720, workShortSide(1280, 720, 1080))
    assertEquals(720, workShortSide(1280, 720, 0))
    // A very long picture is held to the long side a 16:9 one would have.
    assertEquals(518, workShortSide(1080, 4000, 1080))
    assertEquals((1920 * 1080 * 60 * 0.14).toInt(), exportBitrate(1920, 1080, 60.0))
    assertEquals(2_000_000, exportBitrate(320, 240, 24.0))
    assertEquals(60_000_000, exportBitrate(3840, 2160, 240.0))
  }

  @Test
  fun aFrameRateFromTheFileIsTakenAsTheCommonOneItIsNearest() {
    assertEquals(Rate(30000, 1001), RateMeter.of(29.97))
    assertEquals(Rate(24, 1), RateMeter.of(24.0))
    assertEquals(Rate(28500, 1000), RateMeter.of(28.5))
    // A file's word is taken only for a common rate.
    assertEquals(Rate(30000, 1001), RateMeter.commonOrNull(29.97))
    assertNull(RateMeter.commonOrNull(28.5))
    assertEquals(Rate(60, 1), RateMeter(Rate(60, 1)).rate())
  }
}
