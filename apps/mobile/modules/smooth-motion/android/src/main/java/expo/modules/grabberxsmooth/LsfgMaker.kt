package expo.modules.grabberxsmooth

import java.io.File

/** How much of the network a tier runs. */
internal data class LsfgQuality(val flowScale: Float, val performance: Boolean)

/** The lightest tier a version of LSFG steps down to while it plays. */
internal fun lsfgMaxTier(version: String) = if (version == "4") 3 else 2

/**
 * What tier `tier` runs of what was asked for. 3.1 steps down to its lighter network first; 4 has none, so it only
 * measures motion on less of the picture, which is where most of its time goes.
 */
internal fun lsfgTier(version: String, flowScale: Float, performance: Boolean, tier: Int): LsfgQuality = when {
  version == "4" -> LsfgQuality(minOf(flowScale, floatArrayOf(1f, 0.5f, 0.35f, 0.25f)[tier]), false)
  tier == 0 -> LsfgQuality(flowScale, performance)
  tier == 1 -> LsfgQuality(minOf(flowScale, 0.5f), true)
  else -> LsfgQuality(minOf(flowScale, 0.35f), true)
}

/** The tiers that differ, the heaviest first. */
internal fun lsfgTiers(version: String, flowScale: Float, performance: Boolean): List<LsfgQuality> =
  (0..lsfgMaxTier(version)).map { lsfgTier(version, flowScale, performance, it) }.distinct()

/**
 * About what a tier costs beside the others. Measured on a PC's card with both versions: a third of the work doesn't
 * depend on the part of the picture motion is measured on, and the lighter network does about 0.7 of the other's.
 */
internal fun lsfgCost(quality: LsfgQuality): Double =
  (0.3 + 0.7 * quality.flowScale * quality.flowScale) * (if (quality.performance) 0.7 else 1.0)

/** LSFG with the shaders and the quality asked for. `offline` makes a file at that quality, however slow it is. */
internal class LsfgMaker(options: SmoothOptions, cacheDir: File, offline: Boolean) : FrameMaker {
  private val version = options.lsfgVersion
  private val shaders = options.lsfgShaders
  private val tiers = lsfgTiers(version, options.lsfgFlowScale.toFloat(), options.lsfgPerformance).let { if (offline) it.take(1) else it }

  override val name = "LSFG"
  override val costs = tiers.map(::lsfgCost)
  override val asked = "lsfg $version ${options.lsfgFlowScale} ${options.lsfgPerformance}"
  override val programs = File(cacheDir, "lsfg-pipelines.bin").path

  override fun create(width: Int, height: Int, places: Int): Long {
    val scales = tiers.map { it.flowScale }.toFloatArray()
    val performances = tiers.map { it.performance }.toBooleanArray()
    return LsfgNative.create(width, height, version, scales, performances, places, shaders, programs)
  }

  override fun select(handle: Long, tier: Int) = LsfgNative.select(handle, tier)
  override fun attach(handle: Long) = LsfgNative.attach(handle)
  override fun claim(handle: Long, slot: Int): Boolean {
    LsfgNative.claim(handle, slot)
    return true
  }
  override fun push(handle: Long, slot: Int, prime: Boolean) = LsfgNative.push(handle, slot, prime)
  override fun draw(handle: Long, t: Float) = LsfgNative.draw(handle, t)
  override fun cost(handle: Long, tier: Int, made: Float) = LsfgNative.cost(handle, tier, made)
  override fun ready(handle: Long, slot: Int) = LsfgNative.ready(handle, slot)
  override fun give(handle: Long, slot: Int) = LsfgNative.give(handle, slot)
  override fun cut(handle: Long, number: Long) = LsfgNative.cut(handle, number)
  override fun detach(handle: Long) = LsfgNative.detach(handle)
  override fun close(handle: Long) = LsfgNative.close(handle)
}
