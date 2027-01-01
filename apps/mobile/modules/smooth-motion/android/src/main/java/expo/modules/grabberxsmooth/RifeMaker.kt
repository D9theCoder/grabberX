package expo.modules.grabberxsmooth

import java.io.File

/**
 * The shorter side of the picture RIFE looks for motion in while a video plays, on a phone that was asked for nothing else. It
 * is the smallest there is, as no phone measured so far has time for more. The frames themselves keep their full size.
 */
internal const val RIFE_AUTO = 224

/** The same for a file, which nobody waits for. */
internal const val RIFE_FILE_AUTO = 432

/** Where RIFE looks for motion: at the detail asked for, whatever that takes, and otherwise at the phone's own. */
internal fun rifeSide(detail: Int, offline: Boolean): Int = if (detail > 0) detail else if (offline) RIFE_FILE_AUTO else RIFE_AUTO

/** RIFE, whose network and weights are in the library. */
internal class RifeMaker(options: SmoothOptions, cacheDir: File, offline: Boolean) : FrameMaker {
  private val side = rifeSide(options.rifeDetail, offline)

  override val name = "RIFE"
  override val hold get() = 2
  override val programs = File(cacheDir, "rife-programs.bin").path

  override fun create(width: Int, height: Int, places: Int) = RifeNative.create(width, height, intArrayOf(side), places, programs)

  override fun attach(handle: Long) = RifeNative.attach(handle)
  override fun claim(handle: Long, slot: Int) = RifeNative.claim(handle, slot)
  override fun push(handle: Long, slot: Int, prime: Boolean) = RifeNative.push(handle, slot, prime)
  override fun draw(handle: Long, t: Float) = RifeNative.draw(handle, t)
  override fun ready(handle: Long, slot: Int) = RifeNative.ready(handle, slot)
  override fun give(handle: Long, slot: Int) = RifeNative.give(handle, slot)
  override fun cut(handle: Long, number: Long) = RifeNative.cut(handle, number)
  override fun detach(handle: Long) = RifeNative.detach(handle)
  override fun close(handle: Long) = RifeNative.close(handle)
}
