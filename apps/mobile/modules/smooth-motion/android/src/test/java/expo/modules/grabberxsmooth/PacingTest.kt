package expo.modules.grabberxsmooth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** When smooth motion steps down, and that a seek is never the reason. */
class PacingTest {
  private var now = 0L
  private val pacing = Pacing { now }

  /** Source frames `gapMs` apart, each with `missed` of its two frames not drawn in time. True if it stepped down. */
  private fun play(frames: Int, gapMs: Long, missed: Int): Boolean {
    var slow = false
    repeat(frames) {
      now += gapMs * 1_000_000
      pacing.arrived()
      repeat(missed) { pacing.miss() }
      repeat(2 - missed) { pacing.hit() }
      if (pacing.judge(stalled = pacing.hits == 0 && pacing.misses >= 12) != null) slow = true
    }
    return slow
  }

  @Test
  fun framesMissedRightAfterAnySeekNeverStepDown() {
    // However long the first frame takes, and however many frames come at once.
    for (waitMs in listOf(0L, 100L, 1_500L, 10_000L)) for (burst in 1..60) {
      assertFalse(play(30, 33, missed = 0))
      pacing.jumped()
      now += waitMs * 1_000_000
      assertFalse("$burst frames after $waitMs ms", play(burst, 5, missed = 2))
      assertFalse(play(60, 33, missed = 0))
    }
  }

  @Test
  fun anEngineThatStaysTooSlowIsStillNoticedAfterASeek() {
    pacing.jumped()
    assertTrue(play(90, 33, missed = 2))
  }

  @Test
  fun aNewEngineIsNotJudgedSoonerBecauseOfASeek() {
    pacing.adopted(5_000_000_000L)
    pacing.jumped()
    assertFalse(play(140, 33, missed = 2))
    assertTrue(play(60, 33, missed = 2))
  }

  @Test
  fun smoothingAlwaysComesBackAndWaitsLongerEachTime() {
    var last = 0L
    repeat(12) {
      pacing.rest()
      assertTrue(pacing.resting)
      val from = now
      while (pacing.resting) now += 1_000_000_000L
      val waited = now - from
      assertTrue(waited >= last && waited <= Pacing.MAX_REST_NS)
      last = waited
    }
    pacing.rest()
    pacing.jumped()
    assertFalse(pacing.resting)
    pacing.rest()
    now += Pacing.REST_NS
    assertFalse(pacing.resting)
  }

  @Test
  fun aFewMissesAreFineAndManyAreNot() {
    repeat(Pacing.WINDOW - 1) { assertNull(pacing.judge(false)) }
    repeat(2) { pacing.miss() }
    assertNull(pacing.judge(false))
    repeat(3) { pacing.miss() }
    repeat(Pacing.WINDOW - 1) { assertNull(pacing.judge(false)) }
    assertNotNull(pacing.judge(false))
    assertEquals(0, pacing.misses)
  }
}
