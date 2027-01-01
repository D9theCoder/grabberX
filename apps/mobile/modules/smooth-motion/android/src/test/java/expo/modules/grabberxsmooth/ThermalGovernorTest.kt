package expo.modules.grabberxsmooth

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** When a hot or slow phone does less, and when it does more again. */
class ThermalGovernorTest {
  private val second = 1_000_000_000L
  private val gap = second / 30
  private val cool = Heat(0)
  /** LSFG 4's four, 3.1's three, and open-svpflow's. */
  private val ladders = listOf(
    lsfgTiers("4", 1f, false).map(::lsfgCost),
    lsfgTiers("3.1", 1f, false).map(::lsfgCost),
    listOf(3.4, 2.25, 1.5, 1.0),
  )

  /** A program that does what its governor says at once, on a card that needs `share` of the time there is for a tier. */
  private inner class Phone(val costs: List<Double>) {
    var now = second
    val governor = ThermalGovernor(costs) { now }
    val changes = mutableListOf<Triple<Long, Int, Int>>()

    /** What tier `tier` takes when the heaviest one takes `heaviest`. */
    fun part(heaviest: Double, tier: Int) = heaviest * costs[tier] / costs[0]

    fun play(seconds: Double, heat: Heat, share: (Int) -> Double) {
      val end = now + (seconds * second).toLong()
      while (now < end) {
        now += gap
        governor.feel(heat)
        val from = if (governor.stopped) costs.size else governor.tier
        if (!governor.stopped) governor.sample(governor.tier, share(governor.tier))
        when (governor.next()) {
          Move.LIGHTER -> governor.moved(governor.tier + 1)
          Move.HEAVIER -> governor.moved(governor.tier - 1)
          Move.STOP, null -> Unit
        }
        // What a program does once it has cooled down: it opens its engine again.
        if (from == costs.size && !governor.stopped) governor.opened(governor.first(0))
        val to = if (governor.stopped) costs.size else governor.tier
        if (to != from) changes += Triple(now, from, to)
      }
    }
  }

  @Test
  fun aStartLeavesTimeForTheAppsOwnScreensAndWastesNoneOfTheRest() {
    for (costs in ladders) for (percent in 1..400) {
      val lightest = percent / 100.0
      val needs = costs.map { lightest * it / costs.last() }
      val start = startTier(costs, lightest)
      if (start == null) assertTrue(needs.last() > LAST_SHARE)
      else {
        assertTrue(needs[start] <= if (start == costs.lastIndex) LAST_SHARE else MOST_SHARE)
        assertTrue(needs.take(start).all { it > MOST_SHARE })
      }
    }
  }

  @Test
  fun aLoadThatFitsNeverChangesAnything() {
    for (costs in ladders) for (heat in listOf(Heat.UNKNOWN, cool, Heat(Heat.LIGHT), Heat(0, 0.8f))) {
      val phone = Phone(costs)
      phone.play(600.0, heat) { phone.part(0.7, it) }
      assertEquals(emptyList<Any>(), phone.changes)
    }
  }

  @Test
  fun aCardWithNoTimeLeftDoesLessBeforeASecondIsOver() {
    for (costs in ladders) {
      val phone = Phone(costs)
      phone.play(1.0, cool) { phone.part(1.1, it) }
      assertTrue(phone.governor.tier >= 1)
    }
  }

  @Test
  fun aFewSlowFramesAreNoReason() {
    val phone = Phone(ladders[0])
    var frame = 0
    phone.play(300.0, cool) { if (frame++ % 20 < 2) 1.5 else 0.5 }
    assertEquals(emptyList<Any>(), phone.changes)
  }

  @Test
  fun heatAloneAsksForLessButNoLessThanItsStatusAndOneStepASecond() {
    for (costs in ladders) for ((heat, floor) in listOf(
      Heat(Heat.MODERATE) to costs.size / 2,
      Heat(0, 1f) to costs.size / 2,
      Heat(Heat.SEVERE) to costs.lastIndex,
    )) {
      val phone = Phone(costs)
      phone.play(0.05, heat) { 0.1 }
      assertEquals("at once", 1, phone.governor.tier)
      phone.play(60.0, heat) { 0.1 }
      assertEquals(floor, phone.governor.tier)
      for ((one, next) in phone.changes.zipWithNext()) assertTrue(next.first - one.first >= second)
    }
  }

  @Test
  fun aCriticalPhoneStopsAtOnceAndComesBackFromTheLightestUp() {
    for (costs in ladders) for (status in Heat.CRITICAL..6) {
      val phone = Phone(costs)
      phone.play(0.05, Heat(status)) { 0.1 }
      assertTrue(phone.governor.stopped)
      // Still hot, only less so.
      phone.play(60.0, Heat(Heat.SEVERE)) { 0.1 }
      phone.play(60.0, Heat(0, 0.9f)) { 0.1 }
      assertTrue(phone.governor.stopped)
      phone.changes.clear()
      phone.play(4.0, cool) { 0.1 }
      assertTrue("too soon", phone.governor.stopped)
      phone.play(60.0, cool) { 0.1 }
      assertEquals((costs.size downTo 0).zipWithNext(), phone.changes.map { it.second to it.third })
      for ((one, next) in phone.changes.zipWithNext()) assertTrue(next.first - one.first >= 5 * second)
    }
  }

  @Test
  fun heatThatPassesGivesEverythingBack() {
    for (costs in ladders) {
      val phone = Phone(costs)
      phone.play(30.0, cool) { phone.part(0.6, it) }
      phone.play(60.0, Heat(Heat.SEVERE)) { phone.part(0.9, it) }
      assertEquals(costs.lastIndex, phone.governor.tier)
      phone.play(60.0, cool) { phone.part(0.6, it) }
      assertEquals(0, phone.governor.tier)
    }
  }

  @Test
  fun aWarmPhoneTakesOnNoMore() {
    for (heat in listOf(Heat(Heat.MODERATE), Heat(0, 0.9f), Heat(Heat.LIGHT, 0.86f))) {
      val phone = Phone(ladders[0])
      phone.governor.opened(3)
      phone.play(3600.0, heat) { 0.05 }
      assertTrue(phone.changes.none { it.third < it.second })
    }
  }

  @Test
  fun aLoadOnlyALighterTierTakesSettlesThere() {
    for (costs in ladders) {
      val phone = Phone(costs)
      phone.play(200.0, cool) { phone.part(1.3, it) }
      assertTrue(phone.changes.all { it.third > it.second })
      assertTrue(phone.part(1.3, phone.governor.tier) < 1)
    }
  }

  @Test
  fun stepsUpThatFailComeEverLessOften() {
    // It looks as if there were room, each time.
    val phone = Phone(ladders[0])
    phone.play(900.0, cool) { if (it == 0) 1.5 else 0.1 }
    val ups = phone.changes.filter { it.third < it.second }.map { it.first }
    assertTrue("${ups.size} steps up in 15 minutes", ups.size in 3..20)
    assertTrue(ups.last() - ups[ups.lastIndex - 1] >= 60 * second)
  }

  @Test
  fun aTierWhereFramesCameLateIsLeftAloneForAMinuteAndThenLonger() {
    val phone = Phone(ladders[0])
    var wait = 60 * second
    repeat(4) {
      phone.governor.feel(cool)
      phone.governor.moved(1, late = true)
      val left = phone.now
      while (phone.governor.tier == 1) phone.play(1.0, cool) { 0.1 }
      assertTrue(phone.now - left >= wait)
      wait = minOf(2 * wait, 300 * second)
      // Long enough that the step up counts as one that lasted.
      phone.play(20.0, cool) { 0.1 }
    }
  }

  @Test
  fun aCardThatLooksBusyBecauseItSlowedItselfDownIsTriedAgain() {
    val phone = Phone(ladders[0])
    phone.play(5.0, Heat(Heat.MODERATE)) { 0.5 }
    phone.changes.clear()
    phone.play(290.0, cool) { 0.8 }
    assertEquals(emptyList<Any>(), phone.changes)
    phone.play(20.0, cool) { 0.8 }
    assertEquals(1, phone.governor.tier)
  }

  @Test
  fun aPhoneThatDoesNotSayHowHotItIsShowsItByTheTimeItTakes() {
    for ((heat, steps) in listOf(Heat.UNKNOWN to 1, cool to 0)) {
      val phone = Phone(ladders[0])
      phone.play(10.0, heat) { 0.6 }
      phone.play(3.0, heat) { if (it == 0) 0.9 else 0.7 }
      assertEquals(steps, phone.changes.size)
    }
  }

  @Test
  fun loopsOfAShortVideoDoNotKeepItFromRecovering() {
    val phone = Phone(ladders[0])
    phone.play(1.5, Heat(Heat.MODERATE)) { 0.1 }
    repeat(20) {
      phone.play(2.0, cool) { 0.1 }
      phone.governor.jumped()
    }
    assertEquals(0, phone.governor.tier)
  }

  @Test
  fun framesLeftOutComeBackBeforeAHeavierTier() {
    val phone = Phone(ladders[0])
    phone.governor.opened(3)
    phone.governor.moved(3, lighter = true)
    var move: Move? = null
    while (move == null) {
      phone.now += gap
      phone.governor.sample(3, 0.4)
      move = phone.governor.next(thinned = true)
    }
    assertEquals(Move.HEAVIER, move)
    phone.governor.moved(3, lighter = false)
    assertEquals(3, phone.governor.tier)
  }

  @Test
  fun whatWasMeasuredAtAnotherTierOrMakesNoSenseIsLeftOut() {
    val phone = Phone(ladders[0])
    repeat(300) {
      phone.now += gap
      phone.governor.sample(1, 9.0)
      phone.governor.sample(0, Double.NaN)
      phone.governor.sample(0, Double.POSITIVE_INFINITY)
      assertNull(phone.governor.next())
    }
  }

  @Test
  fun aHotPhoneOpensAVideoAtWhatItCanTake() {
    val governor = ThermalGovernor(ladders[0]) { 0 }
    assertEquals(1, governor.first(1))
    governor.feel(Heat(Heat.SEVERE))
    assertEquals(3, governor.first(1))
  }

  @Test
  fun whatAndroidDoesNotKnowIsUnknown() {
    assertEquals(Heat.UNKNOWN, Heat.of(null, null))
    assertEquals(Heat.UNKNOWN, Heat.of(-1, Float.NaN))
    assertEquals(Heat.UNKNOWN, Heat.of(7, -1f))
    assertEquals(Heat(6, 0.5f), Heat.of(6, 0.5f))
    assertTrue(Heat.UNKNOWN.cool)
    assertFalse(Heat(0, 0.85f).cool)
  }
}
