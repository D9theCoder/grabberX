package expo.modules.grabberxsmooth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Unit tests for live-tee capture cleanliness, warm engine reuse cache, and fast frame-rate detection. */
class LiveCaptureAndCacheTest {
  @Test
  fun liveCaptureAcceptsCleanPassFromStartToEnd() {
    val tracker = LiveCaptureTracker()
    assertTrue(tracker.begin(firstTimeUs = 0L, speed = 1.0, tier = 0, stride = 1, engineReady = true))
    repeat(LiveCaptureTracker.MIN_FRAMES) { i ->
      assertTrue(tracker.onFrame(i * 16_666L, tier = 0, stride = 1))
    }
    assertTrue(tracker.canFinish())
  }

  @Test
  fun liveCaptureRejectsMidVideoStartOrNonUnitSpeedOrSteppedDownStart() {
    val tracker = LiveCaptureTracker()
    assertFalse(tracker.begin(firstTimeUs = 500_000L, speed = 1.0, tier = 0, stride = 1, engineReady = true))
    assertFalse(tracker.begin(firstTimeUs = 0L, speed = 0.5, tier = 0, stride = 1, engineReady = true))
    assertFalse(tracker.begin(firstTimeUs = 0L, speed = 1.0, tier = 1, stride = 1, engineReady = true))
    assertFalse(tracker.begin(firstTimeUs = 0L, speed = 1.0, tier = 0, stride = 2, engineReady = true))
    assertFalse(tracker.begin(firstTimeUs = 0L, speed = 1.0, tier = 0, stride = 1, engineReady = false))
    assertFalse(tracker.canFinish())
  }

  @Test
  fun liveCaptureTaintsOnDropOrSeekOrTierStepDown() {
    val tracker = LiveCaptureTracker()
    assertTrue(tracker.begin(firstTimeUs = 0L, speed = 1.0, tier = 0, stride = 1, engineReady = true))
    assertTrue(tracker.onFrame(0L, tier = 0, stride = 1))
    assertTrue(tracker.onFrame(16_666L, tier = 0, stride = 1))
    // Seek backwards taints the pass.
    assertFalse(tracker.onFrame(10_000L, tier = 0, stride = 1))
    assertFalse(tracker.canFinish())

    assertTrue(tracker.begin(firstTimeUs = 0L, speed = 1.0, tier = 0, stride = 1, engineReady = true))
    repeat(LiveCaptureTracker.MIN_FRAMES) { i -> assertTrue(tracker.onFrame(i * 16_666L, tier = 0, stride = 1)) }
    tracker.taint()
    assertFalse(tracker.canFinish())
  }

  @Test
  fun warmSlotReusesMatchingEngineAndEvictsOnTtlOrExplicitEvict() {
    var now = 1_000L
    val closed = mutableListOf<String>()
    val slot = WarmSlot<String, String>(close = { closed.add(it) }, ttlMs = 30_000L, nowMs = { now })

    slot.park("1080x1920", "engine-1")
    // Key mismatch leaves parked engine intact.
    assertNull(slot.take("720x1280"))
    assertTrue(closed.isEmpty())
    // Exact key hit returns the warm engine without closing it.
    assertEquals("engine-1", slot.take("1080x1920"))
    assertTrue(closed.isEmpty())
    // Already taken.
    assertNull(slot.take("1080x1920"))

    // Parking a second engine closes the first.
    slot.park("a", "e1")
    slot.park("b", "e2")
    assertEquals(listOf("e1"), closed)

    // TTL expiry closes the stale engine on take.
    now += 31_000L
    assertNull(slot.take("b"))
    assertEquals(listOf("e1", "e2"), closed)

    // Explicit evict closes immediately (used before PhoneExports runs).
    slot.park("c", "e3")
    slot.evict()
    assertEquals(listOf("e1", "e2", "e3"), closed)
  }

  @Test
  fun rateMeterLocksImmediatelyOnExternalRateOrThreeConsistentGaps() {
    // External container format rate (including non-standard rates like 29.8 fps) is available on frame 0,
    // and measured frame gaps take over once 6 real gaps arrive so a lying container header self-corrects.
    var external: Rate? = RateMeter.of(29.8)
    val withExternal = RateMeter(externalKnown = { external })
    assertEquals(Rate(29800, 1000), withExternal.rate())
    for (i in 0..6) withExternal.add(i * 41_667L) // 24 fps real timestamps
    assertEquals(Rate(24, 1), withExternal.rate())
    val cleared = RateMeter(externalKnown = { null })
    assertNull(cleared.rate())

    // Consistent 30 fps gaps lock in after 3 gaps (4 frames) instead of 6.
    val fast = RateMeter()
    fast.add(0L)
    fast.add(33_333L)
    fast.add(66_666L)
    assertNull(fast.rate())
    fast.add(100_000L)
    assertEquals(Rate(30, 1), fast.rate())

    // Jittery gaps do not lock prematurely at 3 gaps.
    val jittery = RateMeter()
    jittery.add(0L)
    jittery.add(20_000L)
    jittery.add(70_000L)
    jittery.add(100_000L)
    assertNull(jittery.rate())
    jittery.add(133_333L)
    jittery.add(166_666L)
    jittery.add(200_000L)
    assertNotNull(jittery.rate())
  }
}
