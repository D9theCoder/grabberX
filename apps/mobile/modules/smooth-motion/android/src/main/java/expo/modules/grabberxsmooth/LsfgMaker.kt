package expo.modules.grabberxsmooth

import java.io.File

/** How much of the network runs. */
internal data class LsfgQuality(val flowScale: Float, val performance: Boolean)

/** What runs of what was asked for: LSFG 4 has no lighter network. */
internal fun lsfgQuality(version: String, flowScale: Float, performance: Boolean) = LsfgQuality(flowScale, performance && version != "4")

/** LSFG with the shaders and the quality asked for, however slow that is. */
internal class LsfgMaker(options: SmoothOptions, cacheDir: File) : FrameMaker {
  private val version = options.lsfgVersion
  private val shaders = options.lsfgShaders
  private val quality = lsfgQuality(version, options.lsfgFlowScale.toFloat(), options.lsfgPerformance)

  override val name = "LSFG"
  override val programs = File(cacheDir, "lsfg-pipelines.bin").path

  override fun create(width: Int, height: Int, places: Int) =
    LsfgNative.create(width, height, version, floatArrayOf(quality.flowScale), booleanArrayOf(quality.performance), places, shaders, programs)

  override fun attach(handle: Long) = LsfgNative.attach(handle)
  override fun claim(handle: Long, slot: Int): Boolean {
    LsfgNative.claim(handle, slot)
    return true
  }
  override fun push(handle: Long, slot: Int, prime: Boolean) = LsfgNative.push(handle, slot, prime)
  override fun draw(handle: Long, t: Float) = LsfgNative.draw(handle, t)
  override fun ready(handle: Long, slot: Int) = LsfgNative.ready(handle, slot)
  override fun give(handle: Long, slot: Int) = LsfgNative.give(handle, slot)
  override fun cut(handle: Long, number: Long) = LsfgNative.cut(handle, number)
  override fun detach(handle: Long) = LsfgNative.detach(handle)
  override fun close(handle: Long) = LsfgNative.close(handle)
}
