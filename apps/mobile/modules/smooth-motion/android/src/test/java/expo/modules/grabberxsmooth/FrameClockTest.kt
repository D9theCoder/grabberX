package expo.modules.grabberxsmooth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** That smoothed frames never stop coming while source frames do. */
class FrameClockTest {
  @Test
  fun framesKeepComingWhateverTheRateDoes() {
    val rates = listOf(23.976, 24.0, 29.97, 30.0, 45.0, 58.2, 60.0)
    for (target in listOf(60.0, 90.0, 120.0, 144.0, 240.0)) for (first in rates) for (second in rates) for (start in listOf(0L, 1_000L, 50_000L)) {
      if (first >= target || second >= target) continue
      val clock = FrameClock()
      clock.start(start, first / target)
      var last = start.toDouble()
      for (index in start + 1..start + 200) {
        clock.follow(index - 1, (if (index < start + 60) first else second) / target)
        var made = 0
        clock.upTo(index) { _, position ->
          assertTrue("$first to $second at $target: $position after $last", position > last)
          assertTrue(position > index - 1 && position <= index + FrameClock.EPSILON)
          last = position
          made++
        }
        assertTrue("$first to $second at $target: nothing for source frame $index", made > 0)
      }
    }
  }

  @Test
  fun aRateThatWandersALittleKeepsAnEvenPace() {
    val clock = FrameClock()
    clock.start(0, 30.0 / 120)
    val numbers = mutableListOf<Long>()
    for (index in 1L..400L) {
      clock.follow(index - 1, (if (index % 40 < 20) 30.0 else 29.8) / 120)
      clock.upTo(index) { number, _ -> numbers.add(number) }
    }
    assertEquals((1L..1600L).toList(), numbers)
  }

  @Test
  fun onlyALargeJumpBackIsAStart() {
    assertTrue(startedOver(0, 4_000_000))
    assertFalse(startedOver(0, Long.MIN_VALUE))
    assertFalse(startedOver(3_990_000, 4_000_000))
    assertFalse(startedOver(4_033_000, 4_000_000))
  }
}
