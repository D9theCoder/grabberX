package expo.modules.grabberxsmooth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** What RIFE steps down to on a phone too slow for what was asked of it. */
class RifeTierTest {
  @Test
  fun startsAtTheDetailAskedForAndEveryTierAfterItIsLighter() {
    for (detail in listOf(0, 360, 540, 720, 1080)) {
      val tiers = rifeTiers(detail)
      assertEquals(if (detail == 0) RIFE_AUTO else detail, tiers.first())
      assertEquals(224, tiers.last())
      for ((heavier, lighter) in tiers.zipWithNext()) assertTrue(lighter < heavier && rifeCost(lighter) < rifeCost(heavier))
    }
  }

  @Test
  fun costsWhatWasMeasured() {
    // Milliseconds for a frame of 1080p on an RTX 4060 Laptop.
    val measured = mapOf(1080 to 33.6, 720 to 14.4, 540 to 8.8, 360 to 4.3, 288 to 3.4)
    for ((side, ms) in measured) assertEquals(ms / measured.getValue(540), rifeCost(side) / rifeCost(540), 0.25)
  }
}
