package expo.modules.grabberxsmooth

import org.junit.Assert.assertEquals
import org.junit.Test

/** What LSFG and RIFE run at is what was asked for, and nothing else. */
class QualityTest {
  @Test
  fun lsfgRunsAtWhatWasAskedForAndOnly31HasALighterNetwork() {
    for (version in listOf("3.1", "4")) for (scale in listOf(0.25f, 0.5f, 0.75f, 1f)) for (performance in listOf(false, true)) {
      assertEquals(LsfgQuality(scale, performance && version == "3.1"), lsfgQuality(version, scale, performance))
    }
  }

  @Test
  fun rifeLooksAtTheDetailAskedForPlayingOrNot() {
    for (detail in listOf(360, 540, 720, 1080)) for (offline in listOf(false, true)) assertEquals(detail, rifeSide(detail, offline))
    assertEquals(RIFE_AUTO, rifeSide(0, offline = false))
    assertEquals(RIFE_FILE_AUTO, rifeSide(0, offline = true))
  }
}
