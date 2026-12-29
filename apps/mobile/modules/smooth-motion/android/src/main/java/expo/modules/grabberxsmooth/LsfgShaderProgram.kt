package expo.modules.grabberxsmooth

import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.GlTextureInfo
import androidx.media3.common.util.GlUtil
import androidx.media3.common.util.UnstableApi
import java.io.File
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.locks.LockSupport
import kotlin.math.ceil
import kotlin.math.roundToInt
import kotlin.math.roundToLong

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

/** An opened LSFG for one picture size and quality, and the textures it shares with OpenGL. */
private class Lsfg(val handle: Long, val width: Int, val height: Int, val tier: Int, val cacheKey: LsfgCacheKey) {
  private var fbos = listOf<GlTextureInfo>()
  private var made = IntArray(0)
  private var turn = 0

  /** On the GL thread, once. */
  fun attach() {
    val textures = LsfgNative.attach(handle)
    fbos = (0 until LsfgNative.INPUTS).map {
      GlTextureInfo(textures[it], GlUtil.createFboForTexture(textures[it]), C.INDEX_UNSET, width, height)
    }
    made = textures.copyOfRange(LsfgNative.INPUTS, textures.size)
  }

  /** The input to draw the next source frame into, once the card is done with what it held. */
  fun nextInput(): Pair<Int, GlTextureInfo> {
    val slot = turn++ % LsfgNative.INPUTS
    LsfgNative.claim(handle, slot)
    return slot to fbos[slot]
  }

  fun output(slot: Int) = GlTextureInfo(made[slot], C.INDEX_UNSET, C.INDEX_UNSET, width, height)

  /** On the GL thread; closing the engine afterwards may run anywhere. */
  fun detach() {
    for (input in fbos) GlUtil.deleteFbo(input.fboId)
    fbos = emptyList()
    LsfgNative.detach(handle)
  }
}

/** A frame on its way out. Without a `slot` it is source frame `source` itself; with one, it lies `t` of the way there. */
internal class LsfgTick(source: Long, timeUs: Long, val slot: Int = -1, val number: Long = 0, val t: Float = 1f) : Tick(source, timeUs)

/**
 * Smooth motion with LSFG, the frame generator in the user's own Lossless Scaling. Every frame stays on the graphics
 * card: it is drawn into a buffer Vulkan reads, and the frames Vulkan makes are drawn from buffers it wrote. Frames go
 * out on a steady clock, a source frame behind, so the card has that long to draw them; one not drawn in time is left
 * out rather than waited for, and a card that keeps missing steps down to lighter settings.
 */
@UnstableApi
internal class LsfgShaderProgram(
  options: SmoothOptions,
  screenFps: Float,
  hdr: Boolean,
  gate: SmoothGate,
  private val pipelineCache: String,
  offline: Boolean = false,
  knownRate: Rate? = null,
  recorder: LiveRecorder? = null,
) : SmoothingProgram<LsfgTick, Long>(options, screenFps, hdr, gate, offline, knownRate, recorder) {
  override val tag = "GrabberxLsfg"
  override val alignWidth = 2
  override val alignHeight = 2
  override val threads = 1
  override val heldSources = HOLD
  override val overflow = KEPT

  private var engine: Lsfg? = null
  /** Whether we already gave a warm pipeline-cache open one brief frame-0 hold for this video size. */
  private var waitedOpen = false
  /** How many source frames one smoothed frame advances, at the rate measured last. */
  private var step = 1.0
  private val clock = FrameClock()

  override fun process(input: GlTextureInfo, timeUs: Long): Boolean {
    val current = readyEngine() ?: return false
    try {
      feed(current, input, timeUs)
    } catch (e: IllegalStateException) {
      fail("LSFG couldn't take a frame", e)
      emitCopy(input, timeUs)
    }
    return true
  }

  override fun sourceTick(index: Long, timeUs: Long) = LsfgTick(index, timeUs)

  /** A source frame goes out once the next has arrived, by when the frames before it have been drawn. */
  override fun neededSource(tick: LsfgTick) = if (engine == null) null else tick.source + HOLD

  override fun hasEngine() = engine != null

  override fun activeTier(): Int = engine?.tier ?: 0

  override fun targetFpsNow(): Double = meter.rate()?.let(::outputFps) ?: 0.0

  override fun closeEngine() {
    engine?.let(::retire)
    engine = null
  }

  override fun resized() {
    waitedOpen = false
  }

  override fun closeOpened(value: Long) = LsfgNative.close(value)

  override fun keptLimit() = KEPT

  /** The card finishes a frame given back with nobody waiting. */
  override fun discard(tick: LsfgTick) {
    val current = engine ?: return
    if (tick.slot >= 0) LsfgNative.give(current.handle, tick.slot)
  }

  private fun outputFps(source: Rate): Double = minOf(wantedFps(source), source.fps * MAX_PER_SOURCE)

  /**
   * Places for frames made and not yet shown. Those of one source frame still wait while the next one's are drawn, so
   * twice as many as are made of a source frame, about 8 MB each at 1080p.
   */
  private fun places(): Int = (2 * ceil(1 / step).toInt() + 2).coerceIn(MIN_PLACES, 2 * MAX_PER_SOURCE + 2)

  private fun quality(tier: Int) = lsfgTier(options.lsfgVersion, options.lsfgFlowScale.toFloat(), options.lsfgPerformance, tier)

  /** The next tier that draws something lighter than `tier` does. */
  private fun lighterThan(tier: Int): Int? = ((tier + 1)..lsfgMaxTier(options.lsfgVersion)).firstOrNull { quality(it) != quality(tier) }

  private fun learnedKey(out: Double) = "$workWidth x $workHeight ${out.roundToInt()} ${options.lsfgVersion} ${options.lsfgFlowScale} ${options.lsfgPerformance}"

  private fun initialTier(out: Double): Int {
    // A file is made at the settings asked for, however slow they were for playing.
    if (offline) return 0
    val learned = slowTiers[learnedKey(out)] ?: return 0
    return if (System.nanoTime() - learned.second > CAP_NS) 0 else learned.first
  }

  private fun cacheKey(tier: Int): LsfgCacheKey {
    val q = quality(tier)
    return LsfgCacheKey(workWidth, workHeight, options.lsfgVersion, q.flowScale, q.performance, places(), options.lsfgShaders)
  }

  private fun startOpening(tier: Int): Opening<Long> {
    val (w, h) = workWidth to workHeight
    val quality = quality(tier)
    val places = places()
    return open(tier) { LsfgNative.create(w, h, options.lsfgVersion, quality.flowScale, quality.performance, places, options.lsfgShaders, pipelineCache) }
  }

  /** The engine for this video, or null while frames go through as they are. */
  private fun readyEngine(): Lsfg? {
    if (offline && hdr && !broken) abort("HDR videos aren't smoothed on this phone")
    if (broken || hdr) return null
    val rate = meter.rate()
    val worthIt = rate != null && outputFps(rate) > rate.fps + 0.5 && (options.target != 0 || rate.fps * 2 <= screenFps + 1 || speed < 1)
    if (offline && rate != null && !worthIt) {
      abort("This video doesn't need smoothing at these settings")
      return null
    }
    if (!gate.active || (rate != null && !worthIt)) {
      stop()
      return null
    }
    if (yieldsToExport()) return null
    if (rate == null) return engine
    if (pausedForLoad) return null
    val out = outputFps(rate)
    step = rate.fps / out
    engine?.let { current ->
      replacing?.takeIf { it.future.isDone }?.let { pending ->
        replacing = null
        val handle = result(pending)
        if (handle != null) swap(Lsfg(handle, current.width, current.height, pending.tier, cacheKey(pending.tier))) else enterPassthrough()
      }
      return engine
    }
    // Opening compiles the shaders, which takes seconds the first time, so it happens beside the video.
    val pending = opening ?: startOpening(initialTier(out)).also { opening = it }
    // When the pipeline cache is already warm on disk, hold frame 0 briefly so the first second doesn't play unsmoothed.
    if (!pending.future.isDone && !offline) {
      if (waitedOpen || !File(pipelineCache).exists()) return null
      waitedOpen = true
      try {
        pending.future.get(WARM_OPEN_WAIT_MS, TimeUnit.MILLISECONDS)
      } catch (_: TimeoutException) {
        return null
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
        return null
      } catch (_: Exception) {
        // Handled below by `result(pending)` so broken shaders fall back cleanly to passthrough.
      }
    }
    opening = null
    val handle = result(pending)
    if (handle == null) {
      broken = true
      if (offline) abort("LSFG didn't start")
      return null
    }
    val opened = attached(Lsfg(handle, workWidth, workHeight, pending.tier, cacheKey(pending.tier))) ?: return null
    engine = opened
    adopt(WARM_NS)
    restart(resetTimestamps = false)
    return opened
  }

  /** Null, and no more tries, on a phone whose OpenGL can't share its frames with Vulkan. */
  private fun attached(made: Lsfg): Lsfg? = try {
    made.attach()
    made
  } catch (e: IllegalStateException) {
    retire(made)
    fail("LSFG couldn't share frames with OpenGL", e)
    null
  }

  private fun result(pending: Opening<Long>): Long? = try {
    pending.future.get()
  } catch (e: Exception) {
    Log.w(tag, "LSFG didn't start", e)
    null
  }

  private fun swap(next: Lsfg) {
    drainToSourceTicks()
    // Gone before `next` attaches: failing that closes whatever engine is still in place.
    closeEngine()
    engine = attached(next) ?: return
    adopt(WARM_NS)
  }

  private fun feed(engine: Lsfg, input: GlTextureInfo, timeUs: Long) {
    val previous = kept.lastOrNull()
    val frame = keep(input, timeUs, queue = false)
    val (slot, target) = engine.nextInput()
    draw(frame.texture, target)
    val number = LsfgNative.push(engine.handle, slot, starting)

    // The first frame after a start or a seek shows at once; after a change of engine it queues behind the others.
    if (starting || previous == null || previous.index != frame.index - 1) {
      starting = false
      clock.start(frame.index, step)
      if (ticks.isEmpty()) emitCopy(frame.texture, timeUs) else ticks.addLast(LsfgTick(frame.index, timeUs, number = number))
      return
    }
    clock.follow(previous.index, step)
    clock.upTo(frame.index) { frameNumber, position ->
      if (frameNumber % stride != 0L) return@upTo
      val t = (position - previous.index).toFloat()
      if (t >= 1 - SNAP) {
        ticks.addLast(LsfgTick(frame.index, timeUs, number = number))
      } else if (t <= SNAP) {
        ticks.addLast(LsfgTick(previous.index, previous.timeUs, number = number))
      } else {
        val made = LsfgNative.draw(engine.handle, t)
        val time = previous.timeUs + ((timeUs - previous.timeUs) * t.toDouble()).roundToLong()
        if (made >= 0) {
          ticks.addLast(LsfgTick(frame.index, time, made, number, t))
        } else if (offline) {
          // Never when a file is made, which takes no more source frames until the frames made are out.
          abort("LSFG had nowhere to draw a frame")
          return
        } else {
          miss()
        }
      }
    }
    pace(engine)
  }

  private fun pace(engine: Lsfg) {
    val badly = judge(stalled = hits == 0 && misses >= STALLED_MISSES) ?: return
    if (replacing != null) return
    val next = lighterThan(engine.tier)
    if (next != null) {
      // Remembered, so the next video starts where this one ended up.
      if (badly) slowTiers[learnedKey(meter.rate()?.let(::outputFps) ?: 0.0)] = next to System.nanoTime()
      replacing = startOpening(next)
    } else if (canThin(step)) {
      stride *= 2
      resetPacing()
    } else {
      enterPassthrough()
    }
  }

  override fun emit(tick: LsfgTick) {
    val current = engine
    if (tick.slot < 0 || current == null) {
      source(tick.source)?.let { emitCopy(it, tick.timeUs) }
      return
    }
    val waitNs = when {
      offline -> OFFLINE_WAIT_NS
      ending -> 0L
      // Right after start, seek, or loop wrap-around, ExoPlayer bursts decoded frames in <5 ms while `used` is empty.
      // Waiting briefly lets Vulkan finish those first frames so smooth outputs fill the queue and throttle the decoder.
      framesSinceStart <= BURST_FRAMES -> BURST_WAIT_NS
      outstanding >= 2 -> STEADY_WAIT_NS
      else -> 0L
    }
    if (waitNs > 0L && !LsfgNative.ready(current.handle, tick.slot)) {
      awaitReady(current, tick.slot, waitNs)
    }
    if (!LsfgNative.ready(current.handle, tick.slot)) {
      if (offline) {
        LsfgNative.give(current.handle, tick.slot)
        abort("LSFG took too long to draw a frame")
        return
      }
      miss()
      LsfgNative.give(current.handle, tick.slot)
      standIn(tick.source - 1, tick.timeUs)
      return
    }
    if (tick.timeUs > lastEmittedUs) {
      if (LsfgNative.cut(current.handle, tick.number)) {
        // Nothing is drawn across a cut: the nearer of the two shots stands in.
        source(if (tick.t < 0.5f) tick.source - 1 else tick.source)?.let { emitCopy(it, tick.timeUs) }
      } else {
        emitCopy(current.output(tick.slot), tick.timeUs)
      }
    }
    LsfgNative.give(current.handle, tick.slot)
    hit()
  }

  /** Waits up to `maxWaitNs` for Vulkan to finish drawing `slot`, polling at sub-millisecond granularity. */
  private fun awaitReady(engine: Lsfg, slot: Int, maxWaitNs: Long) {
    val until = System.nanoTime() + maxWaitNs
    while (!LsfgNative.ready(engine.handle, slot) && System.nanoTime() < until) {
      if (Thread.currentThread().isInterrupted) break
      LockSupport.parkNanos(500_000L)
    }
  }

  private fun retire(old: Lsfg) {
    old.detach()
    // Closing waits for the card to finish, which the video shouldn't.
    workers().execute { LsfgNative.close(old.handle) }
  }

  private companion object {
    const val HOLD = 1
    const val KEPT = 6
    const val MIN_PLACES = 8
    /** The most frames made of one source frame, which only slow motion reaches. */
    const val MAX_PER_SOURCE = 20
    const val SNAP = 1e-3f
    const val WARM_NS = 500_000_000L
    /** Brief frame-0 wait when the shader pipeline cache is already warm on disk. */
    const val WARM_OPEN_WAIT_MS = 220L
    /** Source frames after start/seek/loop given a bounded GPU wait so the decode burst fills outputs with smooth frames. */
    const val BURST_FRAMES = 8
    const val BURST_WAIT_NS = 25_000_000L
    /** Steady-state grace when >=2 smoothed frames are already buffered downstream. */
    const val STEADY_WAIT_NS = 6_000_000L

    /** The tier a size and frame rate was last found to need, and when. */
    val slowTiers = ConcurrentHashMap<String, Pair<Int, Long>>()
  }
}
