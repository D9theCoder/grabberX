package expo.modules.grabberxsmooth

/** RIFE on Vulkan, through scripts/neural/src/android.rs: change both together. What each call does is in [FrameMaker]. */
internal object RifeNative {
  private val loaded = runCatching { System.loadLibrary("grabberx_neural") }

  /** False in a build without the library, and on an Android too old for it. */
  val present: Boolean get() = loaded.isSuccess

  /** `sides` are the tiers: the shorter side the network looks at a frame in, the largest first. */
  @JvmStatic
  external fun create(width: Int, height: Int, sides: IntArray, outputs: Int, cache: String): Long

  @JvmStatic
  external fun select(handle: Long, tier: Int)

  @JvmStatic
  external fun attach(handle: Long): IntArray

  /** False when the card is too far behind to give the input back. */
  @JvmStatic
  external fun claim(handle: Long, slot: Int): Boolean

  @JvmStatic
  external fun push(handle: Long, slot: Int, prime: Boolean): Long

  @JvmStatic
  external fun draw(handle: Long, t: Float): Int

  @JvmStatic
  external fun cost(handle: Long, tier: Int, made: Float): Long

  @JvmStatic
  external fun ready(handle: Long, slot: Int): Boolean

  @JvmStatic
  external fun give(handle: Long, slot: Int)

  @JvmStatic
  external fun cut(handle: Long, number: Long): Boolean

  @JvmStatic
  external fun detach(handle: Long)

  /** Waits for the frame being drawn, so never on the player's thread. */
  @JvmStatic
  external fun close(handle: Long)
}
