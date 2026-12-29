package expo.modules.grabberxsystem

import kotlin.math.PI
import kotlin.math.abs
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class ExpressiveShapesTest {
  private val angles = (0 until LoadingShapes.POINTS).map { 2 * PI * it / LoadingShapes.POINTS }

  @Test
  fun everyMomentStaysInsideItsViewAndIsNeverEmpty() {
    for (ms in 0L..12_000L step 7) {
      val moment = LoadingShapes.at(ms)
      for (angle in angles) assertTrue("$ms ms", moment.radius(angle) in 0.4..1.0)
    }
  }

  @Test
  fun aShapeDoesNotJumpToTheNext() {
    for (step in 1L..14L) {
      val before = LoadingShapes.at(step * LoadingShapes.MORPH_MS - 1)
      val after = LoadingShapes.at(step * LoadingShapes.MORPH_MS)
      for (angle in angles) assertEquals("step $step", before.radius(angle), after.radius(angle), 0.02)
      val turned = abs(after.turn - before.turn)
      assertTrue("step $step turned $turned", minOf(turned, 2 * PI - turned) < 0.05)
    }
  }

  @Test
  fun progressArrivesAndNeverPassesWhereItGoes() {
    for (from in 0..10) for (to in 0..10) {
      var at = from / 10f
      repeat(200) {
        at = WaveShape.follow(at, to / 10f, 16)
        assertTrue(at in minOf(from, to) / 10f - 1e-4f..maxOf(from, to) / 10f + 1e-4f)
      }
      assertEquals(to / 10f, at, 0f)
    }
  }

  @Test
  fun theWaveIsFlatAtBothEnds() {
    assertEquals(0f, WaveShape.swing(0f), 0f)
    assertEquals(0f, WaveShape.swing(1f), 0f)
    assertEquals(1f, WaveShape.swing(0.5f), 0f)
  }
}
