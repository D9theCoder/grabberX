package expo.modules.grabberxsmooth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** What LSFG steps down to on a phone too slow for what was asked of it. */
class LsfgTierTest {
  private val scales = listOf(0.25f, 0.5f, 0.75f, 1f)

  private fun tiers(version: String, scale: Float, performance: Boolean) = (0..lsfgMaxTier(version)).map { lsfgTier(version, scale, performance, it) }

  @Test
  fun theFirstTierIsWhatWasAskedForAndNoneAfterItIsHeavier() {
    for (version in listOf("3.1", "4")) for (scale in scales) for (performance in listOf(false, true)) {
      val all = tiers(version, scale, performance)
      assertEquals(LsfgQuality(scale, performance && version == "3.1"), all.first())
      for ((heavier, lighter) in all.zipWithNext()) {
        assertTrue(lighter.flowScale <= heavier.flowScale)
        assertTrue(lighter.performance || !heavier.performance)
      }
    }
  }

  @Test
  fun lsfg4HasNoLighterNetworkSoItMeasuresMotionOnLess() {
    for (scale in scales) for (tier in tiers("4", scale, true)) assertFalse(tier.performance)
    assertEquals(listOf(1f, 0.5f, 0.35f, 0.25f), tiers("4", 1f, false).map { it.flowScale })
  }

  @Test
  fun lsfg31StepsDownAsItAlwaysDid() {
    assertEquals(listOf(LsfgQuality(0.75f, false), LsfgQuality(0.5f, true), LsfgQuality(0.35f, true)), tiers("3.1", 0.75f, false))
  }

  @Test
  fun eachTierAnEngineHoldsIsLighterThanTheOneBefore() {
    for (version in listOf("3.1", "4")) for (scale in scales) for (performance in listOf(false, true)) {
      val held = lsfgTiers(version, scale, performance)
      assertEquals(tiers(version, scale, performance).distinct(), held)
      for ((heavier, lighter) in held.zipWithNext()) assertTrue(lsfgCost(lighter) < lsfgCost(heavier))
    }
    assertEquals(4, lsfgTiers("4", 1f, false).size)
    assertEquals(1, lsfgTiers("4", 0.25f, false).size)
  }
}
