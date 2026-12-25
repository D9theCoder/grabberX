package expo.modules.grabberxsmooth

/** LSFG on Vulkan, through scripts/lsfg/src/android.rs. `create` and `close` run anywhere; the rest on the GL thread. */
internal object LsfgNative {
  /** Pictures shared for source frames; the textures after these in `attach` are for the frames made. */
  const val INPUTS = 3

  init {
    System.loadLibrary("grabberx_lsfg")
  }

  /** `version` is "3.1" or "4", which `shaders` must hold. `outputs` is how many frames can be made and not yet given back. */
  @JvmStatic
  external fun create(width: Int, height: Int, version: String, flowScale: Float, performance: Boolean, outputs: Int, shaders: String, cache: String): Long

  @JvmStatic
  external fun attach(handle: Long): IntArray

  /** Waits until the card has read input `slot`, so it may be drawn into again. */
  @JvmStatic
  external fun claim(handle: Long, slot: Int)

  /** Takes in the frame drawn into input `slot`; `prime` starts afresh from it. Returns the frame's number. */
  @JvmStatic
  external fun push(handle: Long, slot: Int, prime: Boolean): Long

  /** Starts the frame `t` of the way between the last two; returns its output, or -1 when none is free. */
  @JvmStatic
  external fun draw(handle: Long, t: Float): Int

  @JvmStatic
  external fun ready(handle: Long, slot: Int): Boolean

  @JvmStatic
  external fun give(handle: Long, slot: Int)

  /** Whether frame `number` starts another shot than the one before it. */
  @JvmStatic
  external fun cut(handle: Long, number: Long): Boolean

  @JvmStatic
  external fun detach(handle: Long)

  @JvmStatic
  external fun close(handle: Long)
}
