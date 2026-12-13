package expo.modules.grabberxsmooth

import java.nio.ByteBuffer

/** open-svpflow, through scripts/svpflow/smooth/src/android.rs. */
internal object SmoothNative {
  init {
    System.loadLibrary("grabberx_smooth")
  }

  @JvmStatic
  external fun open(width: Int, height: Int, fpsNum: Long, fpsDen: Long, superOpt: String, analyseOpt: String, smoothOpt: String, halfSearch: Boolean, nvof: Boolean): Long

  /** The smoothed video's width, height, and frame rate as numerator and denominator. */
  @JvmStatic
  external fun describe(handle: Long): LongArray

  @JvmStatic
  external fun push(handle: Long, index: Long, rgba: ByteBuffer)

  @JvmStatic
  external fun render(handle: Long, n: Int, into: ByteBuffer)

  @JvmStatic
  external fun close(handle: Long)
}
