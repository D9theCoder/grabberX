package expo.modules.grabberxsmooth

/**
 * LSFG on Vulkan, through scripts/lsfg/src/android.rs. `create`, `close` and what is about shader files run anywhere; the
 * rest on the GL thread.
 */
internal object LsfgNative {
  init {
    System.loadLibrary("grabberx_lsfg")
  }

  /**
   * `version` is "3.1" or "4", which `shaders` must hold. The two arrays are the tiers it can run, the heaviest first, and
   * it starts with that one. `outputs` is how many frames can be made and not yet given back.
   */
  @JvmStatic
  external fun create(width: Int, height: Int, version: String, flowScales: FloatArray, performances: BooleanArray, outputs: Int, shaders: String, cache: String): Long

  /** The tier the next source frame goes to. Opens nothing, and frames already started stay as they are. */
  @JvmStatic
  external fun select(handle: Long, tier: Int)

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

  /**
   * Nanoseconds the card takes over a source frame of `tier` and the `made` frames drawn after it. 0 when it hasn't been
   * measured since the last call, or can't be.
   */
  @JvmStatic
  external fun cost(handle: Long, tier: Int, made: Float): Long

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

  /**
   * Makes the shaders of the user's own Lossless.dll at `source` ready for this phone, in `folder`, in place of any there.
   * Returns the names of the files made, one a line. Takes a second or so.
   */
  @JvmStatic
  external fun importShaders(source: String, folder: String): String

  /** Whether the file of shaders at `path` is whole. */
  @JvmStatic
  external fun isWhole(path: String): Boolean
}
