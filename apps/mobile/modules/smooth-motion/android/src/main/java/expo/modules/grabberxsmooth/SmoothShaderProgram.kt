package expo.modules.grabberxsmooth

import android.content.Context
import android.opengl.GLES20
import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.GlObjectsProvider
import androidx.media3.common.GlTextureInfo
import androidx.media3.common.VideoFrameProcessingException
import androidx.media3.common.util.GlProgram
import androidx.media3.common.util.GlUtil
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.GlEffect
import androidx.media3.effect.GlShaderProgram
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CancellationException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.roundToLong

@UnstableApi
internal class SmoothEffect(
  private val options: SmoothOptions,
  private val screenFps: Float,
  private val gate: SmoothGate,
) : GlEffect {
  override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram =
    if (options.engine == "lsfg" && options.lsfgShaders.isNotEmpty()) {
      LsfgShaderProgram(options, screenFps, useHdr, gate, java.io.File(context.cacheDir, "lsfg-pipelines.bin").path)
    } else {
      SmoothShaderProgram(options, screenFps, useHdr, gate)
    }
}

internal data class Rate(val num: Long, val den: Long) {
  val fps: Double get() = num.toDouble() / den
}

private class Cap(val load: Double, val at: Long)

private data class TierSpec(
  val superOpt: String,
  val analyseOpt: String,
  val smoothOpt: String,
  val halfSearch: Boolean,
)

/** The source's frame rate, from the gaps between its frames. */
internal class RateMeter {
  private val gaps = ArrayDeque<Long>()
  private var last = C.TIME_UNSET

  fun add(timeUs: Long) {
    val gap = timeUs - last
    if (last != C.TIME_UNSET && gap > 0 && gap < 200_000) {
      gaps.addLast(gap)
      if (gaps.size > 12) gaps.removeFirst()
    }
    last = timeUs
  }

  fun jumped() {
    last = C.TIME_UNSET
  }

  fun reset() {
    gaps.clear()
    jumped()
  }

  fun rate(): Rate? {
    if (gaps.size < 6) return null
    val fps = 1_000_000.0 / gaps.sorted()[gaps.size / 2]
    val common = COMMON.minBy { abs(it.fps - fps) }
    return if (abs(common.fps - fps) / fps < 0.004) common else Rate((fps * 1000).roundToLong(), 1000)
  }

  private companion object {
    val COMMON = listOf(
      Rate(24000, 1001), Rate(24, 1), Rate(25, 1), Rate(30000, 1001), Rate(30, 1),
      Rate(48, 1), Rate(50, 1), Rate(60000, 1001), Rate(60, 1),
    )
  }
}

/**
 * One opened open-svpflow, for one size and source rate. The program's thread holds it from opening to [close], and each
 * frame being drawn on a worker holds it too, so the library is freed only once nothing is using it any more: a frame
 * still being drawn when the program lets go would otherwise read freed memory and take the app down with it.
 */
private class Engine(
  private val handle: Long,
  val source: Rate,
  val width: Int,
  val height: Int,
  val output: Rate,
  val tier: Int,
) {
  /** How many source frames one smoothed frame advances. */
  val step: Double = source.fps / output.fps
  val bytes: Int = width * height + 2 * (width / 2) * (height / 2)
  val spare = ConcurrentLinkedQueue<ByteBuffer>()

  /** The program's own hold, plus one for each frame being drawn. */
  private val holds = AtomicInteger(1)
  private val closed = AtomicBoolean(false)

  /** Hands in a source frame. Only on the program's thread, which holds the engine until it closes it. */
  fun push(index: Long, yuv: ByteBuffer) = SmoothNative.push(handle, index, yuv)

  /** Draws smoothed frame `n` into `into`, on a worker. False when the engine has already been let go. */
  fun render(n: Int, into: ByteBuffer): Boolean {
    while (true) {
      val count = holds.get()
      if (count == 0) return false
      if (holds.compareAndSet(count, count + 1)) break
    }
    try {
      SmoothNative.render(handle, n, into)
    } finally {
      letGo()
    }
    return true
  }

  /** The program lets go. The library closes now, or when the last frame being drawn finishes. */
  fun close() {
    if (closed.compareAndSet(false, true)) letGo()
  }

  private fun letGo() {
    if (holds.decrementAndGet() == 0) SmoothNative.close(handle)
  }
}

/** An engine being opened on a worker. Abandoned, it closes what it opens instead of handing it over. */
private class Opening(val tier: Int) {
  lateinit var future: Future<Engine>
  private var opened: Engine? = null
  private var abandoned = false

  /** On the worker, once it has opened: false when nobody wants it any more, and then it is closed. */
  @Synchronized
  fun keep(engine: Engine): Boolean {
    if (abandoned) {
      engine.close()
      return false
    }
    opened = engine
    return true
  }

  /** On the program's thread. Never waits: what is still opening is closed by the worker when it is done. */
  @Synchronized
  fun abandon() {
    abandoned = true
    future.cancel(false)
    opened?.close()
    opened = null
  }
}

/**
 * Lock-free handoff of one computed frame buffer between a worker and the GL thread, so an abandoned or timed-out job
 * always returns its direct ByteBuffer to [Engine.spare] without blocking the GL thread.
 */
private class FrameJob(val engine: Engine) {
  lateinit var future: Future<Unit>
  @Volatile var result: ByteBuffer? = null
  @Volatile var failure: Throwable? = null
  // 0 = running, 1 = ready in `result`, 2 = abandoned (worker recycles), 3 = taken by GL thread.
  val state = AtomicInteger(0)

  fun isDone(): Boolean = state.get() != 0 || future.isDone

  fun take(timeoutNs: Long): ByteBuffer? {
    if (state.get() == 0 && timeoutNs > 0L) {
      try {
        future.get(timeoutNs, TimeUnit.NANOSECONDS)
      } catch (_: TimeoutException) {
      } catch (_: CancellationException) {
        return null
      } catch (_: Exception) {
      }
    }
    if (state.compareAndSet(1, 3)) return result
    if (state.compareAndSet(0, 2)) {
      future.cancel(false)
      return null
    }
    if (state.compareAndSet(1, 3)) return result
    return null
  }

  fun abandon() {
    if (state.compareAndSet(0, 2)) {
      future.cancel(false)
    } else if (state.compareAndSet(1, 3)) {
      result?.let { engine.spare.add(it) }
      result = null
    }
  }
}

private class Kept(val index: Long, val timeUs: Long, val texture: GlTextureInfo)

/** A smoothed frame on its way. Without a job it is the source frame itself. */
private class Tick(val source: Long, val timeUs: Long, val between: Boolean, val job: FrameJob?)

internal const val VERTEX_SHADER = """
attribute vec4 aFramePosition;
varying vec2 vTexCoord;
void main() {
  gl_Position = aFramePosition;
  vTexCoord = aFramePosition.xy * 0.5 + 0.5;
}
"""

internal const val COPY_SHADER = """
precision mediump float;
uniform sampler2D uTex;
varying vec2 vTexCoord;
void main() {
  gl_FragColor = texture2D(uTex, vTexCoord);
}
"""

/**
 * Smooth motion in ExoPlayer's effect chain. Each decoded frame is read back and handed to open-svpflow, whose frames
 * are computed on worker threads and go out on a steady clock. Anything it can't keep up with steps down cleanly or
 * passes the video through at its native rate without blocking playback.
 */
@UnstableApi
internal class SmoothShaderProgram(
  private val options: SmoothOptions,
  private val screenFps: Float,
  private val hdr: Boolean,
  private val gate: SmoothGate,
) : GlShaderProgram {
  private var inputListener: GlShaderProgram.InputListener = object : GlShaderProgram.InputListener {}
  private var outputListener: GlShaderProgram.OutputListener = object : GlShaderProgram.OutputListener {}
  private var errorListener = GlShaderProgram.ErrorListener { }
  private var errorExecutor = Executor { it.run() }

  private var workers: ExecutorService? = null
  private val meter = RateMeter()
  private var opening: Opening? = null
  private var replacing: Opening? = null
  private var engine: Engine? = null
  private var broken = false
  private var pausedForLoad = false

  private var width = 0
  private var height = 0
  /** The size frames are smoothed at: the video's, scaled down to the size limit. */
  private var workWidth = 0
  private var workHeight = 0
  private var readBack: ByteBuffer? = null

  private var copy: GlProgram? = null
  private var pack: GlProgram? = null
  /** Where `pack` writes a frame as 4:2:0: a quarter of its width, four bytes a texel, one and a half times its height. */
  private var packed: GlTextureInfo? = null
  private var convert: GlProgram? = null
  private val planes = IntArray(3)
  private var planeWidth = 0
  private var planeHeight = 0

  private val kept = ArrayDeque<Kept>()
  private val spareTextures = ArrayDeque<GlTextureInfo>()
  private val free = ArrayDeque<GlTextureInfo>()
  private val used = ArrayList<GlTextureInfo>()
  private val ticks = ArrayDeque<Tick>()

  /** Only every `stride`th of the engine's frames is made when even the lightest tier is too heavy. */
  private var stride = 1
  private var watched = 0
  private var hits = 0
  private var misses = 0
  private var slowWindows = 0
  private var warmUntil = 0L

  private var nextIndex = 0L
  private var nextFrame = 0L
  private var starting = true
  private var wanting = false
  private var ending = false
  private var lastEmittedUs = Long.MIN_VALUE

  // Only what changes the cost of a frame: the frame rate and method don't, and a cap learnt for one holds for another.
  private val settingsKey = "${options.superOpt}|${options.analyseOpt}|${options.halfSearch}|${options.maxShort}"
  private val speed = if (options.speed > 0) options.speed else 1.0

  override fun setInputListener(inputListener: GlShaderProgram.InputListener) {
    this.inputListener = inputListener
    inputListener.onReadyToAcceptInputFrame()
  }

  override fun setOutputListener(outputListener: GlShaderProgram.OutputListener) {
    this.outputListener = outputListener
  }

  override fun setErrorListener(executor: Executor, errorListener: GlShaderProgram.ErrorListener) {
    errorExecutor = executor
    this.errorListener = errorListener
  }

  override fun queueInputFrame(glObjectsProvider: GlObjectsProvider, inputTexture: GlTextureInfo, presentationTimeUs: Long) {
    guard(presentationTimeUs) {
      configure(inputTexture.width, inputTexture.height)
      meter.add(presentationTimeUs)
      val current = readyEngine()
      if (current == null) {
        if (ticks.isEmpty()) emitCopy(inputTexture, presentationTimeUs)
        else enqueuePassthrough(inputTexture, presentationTimeUs)
      } else {
        feed(current, inputTexture, presentationTimeUs)
      }
    }
    inputListener.onInputFrameProcessed(inputTexture)
    wanting = true
    guard(presentationTimeUs) { pump() }
  }

  override fun releaseOutputFrame(outputTexture: GlTextureInfo) {
    val index = used.indexOfFirst { it.texId == outputTexture.texId }
    if (index < 0) return
    free.addLast(used.removeAt(index))
    guard(C.TIME_UNSET) { pump() }
  }

  override fun signalEndOfCurrentInputStream() {
    guard(C.TIME_UNSET) {
      engine?.let { schedule(it, everything = true) }
      ending = true
      pump()
    }
  }

  override fun flush() {
    drop()
    free.addAll(used)
    used.clear()
    restart(resetTimestamps = true)
    pausedForLoad = false
    wanting = false
    ending = false
    inputListener.onFlush()
    inputListener.onReadyToAcceptInputFrame()
  }

  override fun release() {
    drop()
    close()
    workers?.shutdown()
    workers = null
    try {
      copy?.delete()
      pack?.delete()
      convert?.delete()
      packed?.release()
      for (texture in free + used + spareTextures + kept.map { it.texture }) texture.release()
      if (planes[0] != 0) GLES20.glDeleteTextures(3, planes, 0)
    } catch (e: GlUtil.GlException) {
      throw VideoFrameProcessingException(e)
    }
  }

  private inline fun guard(timeUs: Long, block: () -> Unit) {
    try {
      block()
    } catch (e: GlUtil.GlException) {
      val error = VideoFrameProcessingException.from(e, timeUs)
      errorExecutor.execute { errorListener.onError(error) }
    }
  }

  private fun workerPool(): ExecutorService =
    workers ?: Executors.newFixedThreadPool(WORKERS).also { workers = it }

  private fun ensureWorkBuffers() {
    if (pack == null) {
      pack = program(PACK_SHADER)
      convert = program(PLANES_SHADER)
    }
    if (packed == null && workWidth > 0 && workHeight > 0) {
      packed = texture(workWidth / 4, workHeight * 3 / 2)
      readBack = ByteBuffer.allocateDirect(workWidth * workHeight * 3 / 2).order(ByteOrder.nativeOrder())
    }
  }

  /** The engine for this video, or null while frames go through as they are. */
  private fun readyEngine(): Engine? {
    if (broken || hdr) return null
    if (!gate.active) {
      if (engine != null || opening != null || replacing != null) {
        drainToSourceTicks()
        close()
      }
      return null
    }
    val rate = meter.rate() ?: return engine
    val target = options.target
    val worthIt =
      if (target == 0) 2.0 / speed > 1.0 + 1e-3 && rate.fps * 2 <= screenFps + 1
      else rate.fps < minOf(minOf(target.toDouble(), screenFps.toDouble()) / speed, options.maxFps) - 0.5
    if (!worthIt) {
      if (engine != null || opening != null || replacing != null) {
        drainToSourceTicks()
        close()
      }
      return null
    }
    if (pausedForLoad) return null
    engine?.let { current ->
      if (abs(current.source.fps - rate.fps) / current.source.fps < 0.08) {
        replacing?.let { pending ->
          if (pending.future.isDone) {
            replacing = null
            try {
              swapEngine(pending.future.get())
            } catch (e: Exception) {
              Log.w(TAG, "couldn't step down open-svpflow tier; keeping native rate", e)
              enterPassthrough()
            }
          }
        }
        return engine
      }
      drainToSourceTicks()
      close()
    }
    // Opening compiles the graphics card's programs, so it happens beside the video, which keeps playing.
    val pending = opening ?: startOpening(rate, initialTier(rate)).also { opening = it }
    if (!pending.future.isDone) return null
    opening = null
    return try {
      pending.future.get().also { opened ->
        ensureWorkBuffers()
        engine = opened
        val load = videoLoad(opened.source.fps, opened.output.fps)
        val capped = capFor(opened.tier)
        stride = if (load >= capped && canThin(opened)) 2 else 1
        resetPacing()
        warmUntil = System.nanoTime() + warmNs()
        restart(resetTimestamps = false)
      }
    } catch (e: Exception) {
      fail("open-svpflow didn't start", e)
      null
    }
  }

  private fun startOpening(rate: Rate, tier: Int): Opening = Opening(tier).also { slot ->
    val (w, h) = workWidth to workHeight
    slot.future = workerPool().submit<Engine> {
      val opened = open(rate, w, h, tier)
      if (!slot.keep(opened)) throw CancellationException("no longer wanted")
      opened
    }
  }

  private fun open(rate: Rate, width: Int, height: Int, tier: Int): Engine {
    val spec = tierSpec(tier, rate)
    val handle = SmoothNative.open(width, height, rate.num, rate.den, spec.superOpt, spec.analyseOpt, spec.smoothOpt, spec.halfSearch, false)
    val described = try {
      SmoothNative.describe(handle)
    } catch (e: Throwable) {
      SmoothNative.close(handle)
      throw e
    }
    val (outWidth, outHeight, num, den) = described
    return Engine(handle, rate, outWidth.toInt(), outHeight.toInt(), Rate(num, den), tier)
  }

  private fun expectedOutputFps(rate: Rate): Double {
    val wanted = if (options.target == 0) rate.fps * 2.0 / speed else minOf(options.target.toDouble(), screenFps.toDouble()) / speed
    return minOf(options.maxFps, wanted)
  }

  /**
   * Weighted compute load for each second of watching: motion search runs per source frame and costs far more than
   * drawing one frame. Counted by the clock and not the video's time, so a cap learnt at one speed holds at another.
   */
  private fun videoLoad(sourceFps: Double, outputFps: Double): Double =
    workWidth.toDouble() * workHeight * (sourceFps * 4.0 + maxOf(0.0, outputFps - sourceFps)) * speed

  /** The smallest load lately found too slow for a tier. A hot phone or a busy moment is forgotten after a while. */
  private fun capFor(tier: Int): Double {
    val cap = tierCaps[settingsKey]?.getOrNull(tier) ?: return Double.MAX_VALUE
    return if (System.nanoTime() - cap.at > CAP_NS) Double.MAX_VALUE else cap.load
  }

  private fun warmNs(): Long = if (warmed) WARMED_NS else WARM_NS

  private fun initialTier(rate: Rate): Int {
    if (!tierCaps.containsKey(settingsKey)) return 0
    val outFps = expectedOutputFps(rate)
    val load = videoLoad(rate.fps, outFps)
    val canThinRate = (rate.fps / outFps) * 2 <= 0.5 + 1e-6
    val maxTier = if (canThinRate) 2 else MAX_ENGINE_TIER
    var tier = 0
    while (tier < maxTier && load >= capFor(tier)) {
      tier = nextEngineTier(tier, rate, maxTier) ?: break
    }
    return tier
  }

  private fun rememberSlow(engine: Engine) {
    if (stride > 1) return
    val tier = engine.tier
    if (tier !in 0..MAX_ENGINE_TIER) return
    val load = videoLoad(engine.source.fps, engine.output.fps)
    val caps = tierCaps.computeIfAbsent(settingsKey) { arrayOfNulls(MAX_ENGINE_TIER + 1) }
    synchronized(caps) {
      caps[tier] = Cap(minOf(capFor(tier), load), System.nanoTime())
    }
  }

  private fun tierSpec(tier: Int, rate: Rate): TierSpec {
    val baseSmooth = smoothOpt(rate)
    if (tier <= 0) return TierSpec(options.superOpt, options.analyseOpt, baseSmooth, options.halfSearch)
    val superJson = parseJson(options.superOpt)
    val analyseJson = parseJson(options.analyseOpt)
    val smoothJson = parseJson(baseSmooth)
    // Bigger blocks first, which costs little picture; half-pixel precision is given up only at the last.
    analyseJson.remove("refine")
    val level = if (tier >= MAX_ENGINE_TIER) 2 else 1
    bumpFast(superJson, level)
    bumpFast(analyseJson, level)
    bumpFast(smoothJson, level)
    coarser(analyseJson, overlap = if (tier == 1) 3 else 2)
    if (tier >= MAX_ENGINE_TIER) superJson.remove("pel")
    return TierSpec(superJson.toString(), analyseJson.toString(), smoothJson.toString(), halfSearch = true)
  }

  private fun nextEngineTier(from: Int, rate: Rate, maxTier: Int): Int? {
    val current = tierSpec(from, rate)
    for (candidate in (from + 1)..maxTier) {
      if (tierSpec(candidate, rate) != current) return candidate
    }
    return null
  }

  /**
   * "Double" asks for a rate relative to the video's, 2 / speed, which the app can't cap before the video's own rate is
   * known, so it is capped here like the other targets.
   */
  private fun smoothOpt(rate: Rate): String {
    if (options.target != 0) return options.smoothOpt
    if (rate.fps * 2 / speed <= options.maxFps) return options.smoothOpt
    return try {
      val capped = JSONObject().put("num", options.maxFps.toLong()).put("den", 1).put("abs", true)
      JSONObject(options.smoothOpt).put("rate", capped).toString()
    } catch (e: JSONException) {
      options.smoothOpt
    }
  }

  /** Keeps incoming source frames ordered behind any buffered frames draining after a tier switch or passthrough. */
  private fun enqueuePassthrough(input: GlTextureInfo, timeUs: Long) {
    val index = nextIndex++
    val texture = spareTextures.removeFirstOrNull() ?: texture(workWidth, workHeight)
    draw(input, texture)
    kept.addLast(Kept(index, timeUs, texture))
    ticks.addLast(Tick(index, timeUs, between = false, job = null))
    evictKept(KEPT)
  }

  private fun feed(engine: Engine, input: GlTextureInfo, timeUs: Long) {
    ensureWorkBuffers()
    val index = nextIndex++
    val texture = spareTextures.removeFirstOrNull() ?: texture(workWidth, workHeight)
    draw(input, texture)
    kept.addLast(Kept(index, timeUs, texture))
    evictKept(keptLimit(engine))

    engine.push(index, readPlanes(texture))
    pace(engine)

    // The first frame after a start or a seek shows at once; during a mid-video swap it queues behind draining frames.
    if (starting) {
      starting = false
      nextFrame = floor(index / engine.step + 1e-6).toLong() + 1
      if (engine.width == workWidth && engine.height == workHeight) {
        if (ticks.isEmpty()) emitCopy(texture, timeUs)
        else ticks.addLast(Tick(index, timeUs, between = false, job = null))
      }
    }
    schedule(engine, everything = false)
  }

  private fun evictKept(limit: Int) {
    while (kept.size > limit && (ticks.isEmpty() || kept.first().index < ticks.first().source)) {
      spareTextures.addLast(kept.removeFirst().texture)
    }
    while (kept.size > limit + 16) {
      spareTextures.addLast(kept.removeFirst().texture)
    }
  }

  /**
   * How many source frames the output is held back, so frames are drawn while later ones arrive. In slow motion each
   * source frame stays on screen longer, so fewer give as long to draw in. Each also brings more frames to hold, about
   * 3 MB apiece at 1080p, so they are kept to what fits in a third of the app's heap.
   */
  private fun behind(engine: Engine): Int {
    val usual = maxOf(5, ceil(engine.source.fps * 0.14).toInt()).coerceAtMost(9)
    val wanted = if (speed < 1) maxOf(2, ceil(usual * speed).toInt()) else usual
    val drawnEach = maxOf(1, ceil(1.0 / engine.step).toInt() - 1)
    val fits = (Runtime.getRuntime().maxMemory() / 3 / engine.bytes / drawnEach).toInt() - 1
    return wanted.coerceAtMost(fits).coerceAtLeast(1)
  }

  private fun keptLimit(engine: Engine): Int = maxOf(KEPT, behind(engine) + LOOKAHEAD + 4)

  /** Whether half as many frames would still be at least twice the video's. */
  private fun canThin(engine: Engine): Boolean = engine.step * stride * 2 <= 0.5 + 1e-6

  private fun resetPacing() {
    watched = 0
    hits = 0
    misses = 0
    slowWindows = 0
  }

  /**
   * Watches how many between-frames miss their deadline and steps down the compute tier in the background while native
   * playback continues uninterrupted.
   */
  private fun pace(engine: Engine) {
    if (System.nanoTime() < warmUntil) {
      watched = 0
      hits = 0
      misses = 0
      return
    }
    // A card that draws nothing at all needs no longer look.
    if (warmed && hits == 0 && misses >= STALLED_MISSES && replacing == null) {
      resetPacing()
      rememberSlow(engine)
      stepDown(engine)
      return
    }
    if (++watched < WINDOW) return
    val total = hits + misses
    val missRate = if (total == 0) 0.0 else misses.toDouble() / total
    val slow = misses >= 3 && missRate >= 0.12
    watched = 0
    hits = 0
    misses = 0
    if (!slow) {
      slowWindows = 0
      return
    }
    slowWindows++
    if (replacing != null) return
    if (missRate >= 0.25 || slowWindows >= 2) rememberSlow(engine)
    stepDown(engine)
  }

  private fun stepDown(current: Engine) {
    // Prefer faster search/rendering at full output FPS first (tiers 1..2).
    if (current.tier < 2) {
      val next = nextEngineTier(current.tier, current.source, maxTier = 2)
      if (next != null) {
        replacing = startOpening(current.source, next)
        return
      }
    }
    // At tier 2+, thin output FPS when there is room (e.g. 30->120 down to 30->60), else try the lightest search tier.
    if (canThin(current)) {
      stride *= 2
      resetPacing()
      return
    }
    if (current.tier < MAX_ENGINE_TIER) {
      val next = nextEngineTier(current.tier, current.source, maxTier = MAX_ENGINE_TIER)
      if (next != null) {
        replacing = startOpening(current.source, next)
        return
      }
    }
    enterPassthrough()
  }

  /** Converts queued frames to source-only passthrough ticks so switching engines never drops or reorders frames. */
  private fun drainToSourceTicks() {
    for (tick in ticks) tick.job?.abandon()
    ticks.clear()
    for (frame in kept) {
      if (frame.timeUs > lastEmittedUs) {
        ticks.addLast(Tick(frame.index, frame.timeUs, between = false, job = null))
      }
    }
  }

  private fun swapEngine(next: Engine) {
    drainToSourceTicks()
    engine?.close()
    engine = next
    stride = 1
    resetPacing()
    warmUntil = System.nanoTime() + warmNs()
    nextIndex += 1000
    starting = true
  }

  private fun enterPassthrough() {
    drainToSourceTicks()
    close()
    pausedForLoad = true
    resetPacing()
  }

  /** Starts computing every frame whose neighbours have all arrived. */
  private fun schedule(engine: Engine, everything: Boolean) {
    val newest = kept.lastOrNull()?.index ?: return
    // Frames are held back `behind` source frames, so that many sources' worth of frames are queued at once. A smaller
    // limit dropped frames of 24 and 30 fps video that the card had time for.
    val maxQueued = maxOf(WORKERS * 2, ceil(behind(engine) * (1.0 / engine.step - 1.0)).toInt() + WORKERS)
    var queued = ticks.count { it.job != null && !it.job.isDone() }
    while (true) {
      val position = nextFrame * engine.step
      val source = floor(position + 1e-6).toLong()
      val fraction = (position - source).coerceAtLeast(0.0)
      val between = fraction > 1e-6
      val needed = if (everything) source + (if (between) 1 else 0) else source + LOOKAHEAD
      if (needed > newest) return
      val frame = nextFrame++
      if (frame % stride != 0L) continue
      val first = kept.firstOrNull { it.index == source } ?: continue
      val second = kept.firstOrNull { it.index == source + 1 }
      val timeUs = if (second == null || !between) first.timeUs else first.timeUs + ((second.timeUs - first.timeUs) * fraction).roundToLong()
      // A frame that falls on a source frame is that frame, unless the engine draws at another size.
      val drawn = between || engine.width != workWidth || engine.height != workHeight
      if (!drawn) {
        ticks.addLast(Tick(source, timeUs, between = false, job = null))
        continue
      }
      // Never build an unbounded backlog when workers are saturated: skip the between-frame so native FPS stays smooth.
      if (between && queued >= maxQueued) {
        if (!ending) {
          misses++
        }
        continue
      }
      val job = FrameJob(engine)
      job.future = workerPool().submit<Unit> {
        var into: ByteBuffer? = null
        try {
          if (job.state.get() != 0) return@submit
          into = engine.spare.poll() ?: ByteBuffer.allocateDirect(engine.bytes).order(ByteOrder.nativeOrder())
          into.clear()
          if (!engine.render((frame % Int.MAX_VALUE).toInt(), into)) {
            engine.spare.add(into)
            into = null
            job.state.compareAndSet(0, 2)
            return@submit
          }
          job.result = into
          into = null
          if (!job.state.compareAndSet(0, 1)) {
            job.result?.let { engine.spare.add(it) }
            job.result = null
          }
        } catch (t: Throwable) {
          into?.let { engine.spare.add(it) }
          job.failure = t
          job.state.compareAndSet(0, 2)
        }
      }
      queued++
      ticks.addLast(Tick(source, timeUs, between, job))
    }
  }

  private fun due(tick: Tick): Boolean {
    if (ending) return true
    val current = engine ?: return true
    val newest = kept.lastOrNull()?.index ?: 0
    return tick.source + LOOKAHEAD + behind(current) <= newest
  }

  private fun pump() {
    while (used.size < OUTPUTS) {
      val tick = ticks.firstOrNull() ?: break
      // Held back, so it is computed while later frames arrive instead of being waited for.
      if (!due(tick)) break
      ticks.removeFirst()
      emit(tick)
    }
    if (ending && ticks.isEmpty()) {
      ending = false
      restart(resetTimestamps = true)
      meter.jumped()
      outputListener.onCurrentOutputStreamEnded()
    }
    if (wanting && !ending && used.size < OUTPUTS && ticks.firstOrNull()?.let { due(it) } != true) {
      wanting = false
      inputListener.onReadyToAcceptInputFrame()
    }
  }

  private fun emit(tick: Tick) {
    val engine = engine
    val source = kept.firstOrNull { it.index == tick.source }?.texture
    val job = tick.job
    if (job == null || engine == null) {
      job?.abandon()
      if (source != null) emitCopy(source, tick.timeUs)
      return
    }
    val graceNs = when {
      ending -> 0L
      used.size >= 3 -> 4_000_000L
      used.size >= 1 -> 2_000_000L
      else -> 0L
    }
    val pixels = job.take(graceNs)
    val failure = job.failure
    if (failure != null && failure !is CancellationException) {
      fail("open-svpflow couldn't draw a frame", if (failure is Exception) failure else RuntimeException(failure))
      if (source != null) emitCopy(source, tick.timeUs)
      return
    }
    if (pixels == null) {
      if (!ending) {
        misses++
      }
      if (!tick.between && source != null) emitCopy(source, tick.timeUs)
      return
    }
    if (!ending) hits++
    warmed = true
    if (tick.timeUs > lastEmittedUs) {
      val output = output(engine.width, engine.height)
      upload(engine, pixels)
      drawPlanes(output)
      send(output, tick.timeUs)
    }
    engine.spare.add(pixels)
  }

  private fun emitCopy(source: GlTextureInfo, timeUs: Long) {
    if (timeUs <= lastEmittedUs) return
    val output = output(source.width, source.height)
    draw(source, output)
    send(output, timeUs)
  }

  private fun send(texture: GlTextureInfo, timeUs: Long) {
    used.add(texture)
    lastEmittedUs = timeUs
    outputListener.onOutputFrameAvailable(texture, timeUs)
  }

  private fun output(width: Int, height: Int): GlTextureInfo {
    while (free.isNotEmpty()) {
      val texture = free.removeFirst()
      if (texture.width == width && texture.height == height) return texture
      texture.release()
    }
    return texture(width, height)
  }

  private fun texture(width: Int, height: Int): GlTextureInfo {
    val id = GlUtil.createTexture(width, height, hdr)
    return GlTextureInfo(id, GlUtil.createFboForTexture(id), C.INDEX_UNSET, width, height)
  }

  private fun configure(inputWidth: Int, inputHeight: Int) {
    if (copy == null) copy = program(COPY_SHADER)
    // open-svpflow works on 4:2:0, which needs even sizes.
    val evenWidth = inputWidth and 1.inv()
    val evenHeight = inputHeight and 1.inv()
    if (evenWidth == width && evenHeight == height) return
    drop()
    close()
    meter.reset()
    pausedForLoad = false
    for (texture in kept.map { it.texture } + spareTextures) texture.release()
    kept.clear()
    spareTextures.clear()
    width = evenWidth
    height = evenHeight
    val short = options.maxShort
    val scale = if (short <= 0) 1.0 else minOf(1.0, short.toDouble() / minOf(width, height), short * 16.0 / 9 / maxOf(width, height))
    // Four bytes a texel in `pack`, and two chroma rows side by side: widths in eights, heights in fours.
    workWidth = (width * scale / 8).roundToInt() * 8
    workHeight = (height * scale / 4).roundToInt() * 4
    packed?.release()
    packed = null
    readBack = null
  }

  /** A frame as open-svpflow takes it, converted on the graphics card so only its bytes are read back. */
  private fun readPlanes(source: GlTextureInfo): ByteBuffer {
    val target = packed!!
    val program = pack!!
    GlUtil.focusFramebufferUsingCurrentContext(target.fboId, target.width, target.height)
    program.use()
    program.setSamplerTexIdUniform("uTex", source.texId, 0)
    program.setFloatsUniform("uSize", floatArrayOf(source.width.toFloat(), source.height.toFloat()))
    program.bindAttributesAndUniforms()
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    val pixels = readBack!!
    pixels.clear()
    GLES20.glReadPixels(0, 0, target.width, target.height, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, pixels)
    GlUtil.checkGlError()
    return pixels
  }

  /** A start, a seek or a new engine: nothing before it is a neighbour of what comes next. */
  private fun restart(resetTimestamps: Boolean) {
    meter.jumped()
    if (ticks.isEmpty()) {
      for (frame in kept) spareTextures.addLast(frame.texture)
      kept.clear()
    }
    resetPacing()
    // open-svpflow caches by frame number, so numbers are never used twice for different pictures.
    nextIndex += 1000
    starting = true
    if (resetTimestamps) lastEmittedUs = Long.MIN_VALUE
  }

  /**
   * Forgets the frames being computed. Those not started never are; one already being drawn finishes on its worker,
   * which holds the engine until then, so nothing here waits and the engine may be closed straight after.
   */
  private fun drop() {
    for (tick in ticks) tick.job?.abandon()
    ticks.clear()
  }

  private fun close() {
    opening?.abandon()
    opening = null
    replacing?.abandon()
    replacing = null
    engine?.close()
    engine = null
  }

  private fun fail(what: String, cause: Exception) {
    Log.w(TAG, "$what; playing the video as it is", cause)
    broken = true
    drop()
    close()
  }

  private fun program(fragment: String) = GlProgram(VERTEX_SHADER, fragment).apply {
    setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE)
  }

  private fun draw(source: GlTextureInfo, target: GlTextureInfo) {
    val program = copy!!
    GlUtil.focusFramebufferUsingCurrentContext(target.fboId, target.width, target.height)
    program.use()
    program.setSamplerTexIdUniform("uTex", source.texId, 0)
    program.bindAttributesAndUniforms()
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GlUtil.checkGlError()
  }

  private fun upload(engine: Engine, pixels: ByteBuffer) {
    val fresh = planeWidth != engine.width || planeHeight != engine.height
    if (planes[0] == 0) GLES20.glGenTextures(3, planes, 0)
    GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1)
    var offset = 0
    for (plane in 0..2) {
      val w = if (plane == 0) engine.width else engine.width / 2
      val h = if (plane == 0) engine.height else engine.height / 2
      pixels.limit(offset + w * h)
      pixels.position(offset)
      GLES20.glActiveTexture(GLES20.GL_TEXTURE0 + plane)
      GLES20.glBindTexture(GLES20.GL_TEXTURE_2D, planes[plane])
      if (fresh) {
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MIN_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_MAG_FILTER, GLES20.GL_LINEAR)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_S, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexParameteri(GLES20.GL_TEXTURE_2D, GLES20.GL_TEXTURE_WRAP_T, GLES20.GL_CLAMP_TO_EDGE)
        GLES20.glTexImage2D(GLES20.GL_TEXTURE_2D, 0, GLES20.GL_LUMINANCE, w, h, 0, GLES20.GL_LUMINANCE, GLES20.GL_UNSIGNED_BYTE, pixels)
      } else {
        GLES20.glTexSubImage2D(GLES20.GL_TEXTURE_2D, 0, 0, 0, w, h, GLES20.GL_LUMINANCE, GLES20.GL_UNSIGNED_BYTE, pixels)
      }
      offset += w * h
    }
    pixels.clear()
    GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 4)
    planeWidth = engine.width
    planeHeight = engine.height
    GlUtil.checkGlError()
  }

  private fun drawPlanes(target: GlTextureInfo) {
    val program = convert!!
    GlUtil.focusFramebufferUsingCurrentContext(target.fboId, target.width, target.height)
    program.use()
    program.setSamplerTexIdUniform("uY", planes[0], 0)
    program.setSamplerTexIdUniform("uU", planes[1], 1)
    program.setSamplerTexIdUniform("uV", planes[2], 2)
    program.bindAttributesAndUniforms()
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
    GlUtil.checkGlError()
  }

  private companion object {
    const val TAG = "GrabberxSmooth"
    /** Source frames after a pair's first that the search may look at. */
    const val LOOKAHEAD = 2
    /** Minimum kept source frames; grown dynamically for 60 fps sources. */
    const val KEPT = 12
    const val OUTPUTS = 8
    const val MAX_ENGINE_TIER = 3
    /**
     * How long a new engine is left unjudged. Its first frames take up to a second while the graphics card's programs
     * build, and judging those stepped a video down to the lightest settings within four seconds.
     */
    const val WARM_NS = 2_000_000_000L
    /** Once the card's programs are built, a new engine needs far less time before it is judged. */
    const val WARMED_NS = 500_000_000L
    const val CAP_NS = 5 * 60 * 1_000_000_000L
    const val STALLED_MISSES = 12
    @Volatile var warmed = false
    /** Source frames per adaptive check window (~0.4 s at 60 fps, ~0.8 s at 30 fps). */
    const val WINDOW = 24
    /** Six drew more, but open-svpflow once stalled with that many and twelve frames queued. */
    const val WORKERS = 4

    /** Per-settings smallest load found too slow for each engine tier. */
    val tierCaps = ConcurrentHashMap<String, Array<Cap?>>()

    /** Blocks of 16 at least, overlapped no more than `overlap`: never finer than the settings already ask for. */
    fun coarser(analyse: JSONObject, overlap: Int) {
      val block = analyse.optJSONObject("block") ?: JSONObject().also { analyse.put("block", it) }
      if (block.optInt("w", 16) * block.optInt("h", 16) < 256) {
        block.put("w", 16).put("h", 16).put("overlap", overlap)
      } else if (block.optInt("overlap", 2) > overlap) {
        block.put("overlap", overlap)
      }
    }

    fun parseJson(raw: String): JSONObject = try {
      JSONObject(raw)
    } catch (_: JSONException) {
      JSONObject()
    }

    fun bumpFast(json: JSONObject, level: Int) {
      if (json.optInt("fast", 0) < level) json.put("fast", level)
    }


    // Full-range BT.601 4:2:0, a row of the result to each row of bytes: luma, then both chroma planes two rows a line.
    const val PACK_SHADER = """
precision highp float;
uniform sampler2D uTex;
uniform vec2 uSize;

float luma(float x, float y) {
  vec3 color = texture2D(uTex, vec2(x + 0.5, y + 0.5) / uSize).rgb;
  return dot(color, vec3(77.0, 150.0, 29.0) / 256.0);
}

// Sampled between four pixels, so the filter gives their average.
float chroma(float x, float y, vec3 weights) {
  vec3 color = texture2D(uTex, vec2(x * 2.0 + 1.0, y * 2.0 + 1.0) / uSize).rgb;
  return dot(color, weights) + 128.0 / 255.0;
}

void main() {
  float x = floor(gl_FragCoord.x) * 4.0;
  float row = floor(gl_FragCoord.y);
  if (row < uSize.y) {
    gl_FragColor = vec4(luma(x, row), luma(x + 1.0, row), luma(x + 2.0, row), luma(x + 3.0, row));
    return;
  }
  row -= uSize.y;
  vec3 weights = vec3(-43.0, -85.0, 128.0) / 256.0;
  if (row >= uSize.y / 4.0) {
    row -= uSize.y / 4.0;
    weights = vec3(128.0, -107.0, -21.0) / 256.0;
  }
  float second = step(uSize.x / 2.0, x);
  float y = row * 2.0 + second;
  x -= second * uSize.x / 2.0;
  gl_FragColor = vec4(chroma(x, y, weights), chroma(x + 1.0, y, weights), chroma(x + 2.0, y, weights), chroma(x + 3.0, y, weights));
}
"""

    // Full-range BT.601, the inverse of how the frames were handed to open-svpflow.
    const val PLANES_SHADER = """
precision mediump float;
uniform sampler2D uY;
uniform sampler2D uU;
uniform sampler2D uV;
varying vec2 vTexCoord;
void main() {
  float y = texture2D(uY, vTexCoord).r;
  float u = texture2D(uU, vTexCoord).r - 0.50196;
  float v = texture2D(uV, vTexCoord).r - 0.50196;
  gl_FragColor = vec4(y + 1.402 * v, y - 0.344136 * u - 0.714136 * v, y + 1.772 * u, 1.0);
}
"""
  }
}
