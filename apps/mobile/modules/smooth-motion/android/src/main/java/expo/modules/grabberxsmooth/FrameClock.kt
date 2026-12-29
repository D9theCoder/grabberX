package expo.modules.grabberxsmooth

import kotlin.math.abs
import kotlin.math.floor

/**
 * Which smoothed frame comes next. Frames are counted from source frame 0, so a count made at one frame rate means
 * another moment at another: when the video's measured rate changed while it played, the next frame could lie hundreds
 * of source frames ahead, and the picture stood still until a seek while the sound went on.
 */
internal class FrameClock {
  /** How many source frames one smoothed frame advances. */
  var step = 1.0
    private set
  /** The next frame, whose place among the source frames is `next * step`. */
  var next = 0L
    private set

  /** At a start, a seek or a new engine: the first frame after source frame `index`. */
  fun start(index: Long, step: Double) {
    this.step = step
    next = after(index)
  }

  /** The step for frames after source frame `previous`. One that is about the same changes nothing, so the pace stays even. */
  fun follow(previous: Long, step: Double) {
    if (abs(step - this.step) < this.step * SAME) return
    start(previous, step)
  }

  /** Calls `each` with the number and place of every frame up to source frame `index`. */
  inline fun upTo(index: Long, each: (number: Long, position: Double) -> Unit) {
    while (next * step <= index + EPSILON) {
      val number = advance()
      each(number, number * step)
    }
  }

  fun advance(): Long = next++

  private fun after(index: Long) = floor(index / step + EPSILON).toLong() + 1

  companion object {
    const val EPSILON = 1e-6
    /** Measured rates wander by about a percent where a file rounds its times. */
    const val SAME = 0.02
  }
}

/** Whether the source times jumped back, as when a video starts over without the stream being said to have ended. */
internal fun startedOver(timeUs: Long, lastUs: Long): Boolean = lastUs != Long.MIN_VALUE && timeUs < lastUs - 500_000L
