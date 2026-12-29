package expo.modules.grabberxsystem

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sqrt

/** The arithmetic of `ExpressiveViews.kt`, without Android, so a plain test can check it. Radii are shares of the view's half. */
object LoadingShapes {
  const val POINTS = 120

  /** Compose Material 3's own times and spring (LoadingIndicator.kt). */
  const val MORPH_MS = 650L
  private const val TURN_MS = 4666.0
  private const val DAMPING = 0.6
  private const val STIFFNESS = 200.0

  private fun waves(count: Int, deep: Double) = { angle: Double -> 1 - deep + deep * cos(count * angle) }

  private fun oval(short: Double) = { angle: Double -> short / sqrt((short * cos(angle)).pow(2) + sin(angle).pow(2)) }

  /** A polygon whose corners are drawn in, as Material's are round. */
  private fun polygon(sides: Int, round: Double) = { angle: Double ->
    val slice = 2 * PI / sides
    val from = abs(((angle % slice) + slice) % slice - slice / 2)
    val flat = cos(PI / sides)
    val edge = flat / cos(from)
    // Smoothly the smaller of the edge and a circle inside the corners.
    val circle = 1 - round
    (edge.pow(-16.0) + circle.pow(-16.0)).pow(-1 / 16.0)
  }

  private fun pill(short: Double) = { angle: Double ->
    val x = abs(cos(angle))
    val y = abs(sin(angle))
    // The straight side where it is reached before the round end, whose middle is `1 - short` out.
    val side = if (y > 1e-6) short / y else Double.MAX_VALUE
    if (side * x <= 1 - short) side else {
      val out = (1 - short) * x
      out + sqrt(short * short - ((1 - short) * y).pow(2))
    }
  }

  /** Soft burst, 9-sided cookie, pentagon, pill, sunny, 4-sided cookie, oval: the order Material shows them in. */
  val shapes: List<(Double) -> Double> = listOf(waves(10, 0.09), waves(9, 0.05), polygon(5, 0.08), pill(0.62), waves(8, 0.075), waves(4, 0.1), oval(0.7))

  /** How far a spring from 0 to 1 is after `ms`. It goes past 1 and comes back. */
  fun spring(ms: Long): Double {
    val seconds = ms / 1000.0
    val speed = sqrt(STIFFNESS)
    val bounce = speed * sqrt(1 - DAMPING * DAMPING)
    return 1 - exp(-DAMPING * speed * seconds) * (cos(bounce * seconds) + DAMPING * speed / bounce * sin(bounce * seconds))
  }

  class Moment(val turn: Double, private val from: (Double) -> Double, private val to: (Double) -> Double, private val share: Double) {
    fun radius(angle: Double): Double = ((1 - share) * from(angle) + share * to(angle)).coerceIn(0.0, 1.0)
  }

  /** What is drawn `ms` after the start. */
  fun at(ms: Long): Moment {
    val step = ms / MORPH_MS
    val moved = if (ms == 0L) 0.0 else spring(ms % MORPH_MS)
    val from = shapes[(step % shapes.size).toInt()]
    val to = shapes[((step + 1) % shapes.size).toInt()]
    // A quarter turn with every new shape, on top of a slow turn that never stops.
    val turn = (step + moved) * PI / 2 + 2 * PI * ms / TURN_MS
    return Moment(turn % (2 * PI), from, to, moved)
  }
}

object WaveShape {
  private const val FOLLOW_MS = 160.0

  /** The wave at `along` wavelengths, -1 to 1. */
  fun height(along: Float): Float = sin(2 * PI * along).toFloat()

  /** How much of the wave there is: none at the very start and end, where it has no room. */
  fun swing(fraction: Float): Float = (minOf(fraction, 1 - fraction) / 0.08f).coerceIn(0f, 1f)

  /** `from` on its way to `to`, `ms` later. */
  fun follow(from: Float, to: Float, ms: Long): Float {
    val next = to + (from - to) * exp(-ms.coerceIn(0L, 1000L) / FOLLOW_MS).toFloat()
    return if (abs(next - to) < 0.001f) to else next
  }
}
