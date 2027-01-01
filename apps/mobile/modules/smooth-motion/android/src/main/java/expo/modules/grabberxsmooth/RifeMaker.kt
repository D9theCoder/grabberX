package expo.modules.grabberxsmooth

import java.io.File

/** Where RIFE looks for motion on a phone that was asked for nothing else: a phone's card has far less to spend than a PC's. */
internal const val RIFE_AUTO = 432

/**
 * The shorter sides RIFE looks at the frames in, the largest first. The frames themselves keep their full size in every one.
 * `detail` is the largest wanted, 0 for the phone's own.
 */
internal fun rifeTiers(detail: Int): List<Int> {
  val most = if (detail > 0) detail else RIFE_AUTO
  return listOf(most) + listOf(720, 540, 432, 360, 288, 224).filter { it < most }
}

/**
 * About what a tier costs beside the others. Measured on a PC's card, which spends as long on drawing a whole frame as the
 * network does on a picture of 190 pixels.
 */
internal fun rifeCost(side: Int): Double = 190.0 * 190 + side.toDouble() * side

/** RIFE, whose network and weights are in the library. `offline` makes a file at the detail asked for, however slow it is. */
internal class RifeMaker(options: SmoothOptions, cacheDir: File, offline: Boolean) : FrameMaker {
  private val tiers = rifeTiers(options.rifeDetail).let { if (offline) it.take(1) else it }

  override val name = "RIFE"
  override val costs = tiers.map(::rifeCost)
  override val hold get() = 2
  override val asked = "rife ${tiers.first()}"
  override val programs = File(cacheDir, "rife-programs.bin").path

  override fun create(width: Int, height: Int, places: Int) = RifeNative.create(width, height, tiers.toIntArray(), places, programs)

  override fun select(handle: Long, tier: Int) = RifeNative.select(handle, tier)
  override fun attach(handle: Long) = RifeNative.attach(handle)
  override fun claim(handle: Long, slot: Int) = RifeNative.claim(handle, slot)
  override fun push(handle: Long, slot: Int, prime: Boolean) = RifeNative.push(handle, slot, prime)
  override fun draw(handle: Long, t: Float) = RifeNative.draw(handle, t)
  override fun cost(handle: Long, tier: Int, made: Float) = RifeNative.cost(handle, tier, made)
  override fun ready(handle: Long, slot: Int) = RifeNative.ready(handle, slot)
  override fun give(handle: Long, slot: Int) = RifeNative.give(handle, slot)
  override fun cut(handle: Long, number: Long) = RifeNative.cut(handle, number)
  override fun detach(handle: Long) = RifeNative.detach(handle)
  override fun close(handle: Long) = RifeNative.close(handle)
}
