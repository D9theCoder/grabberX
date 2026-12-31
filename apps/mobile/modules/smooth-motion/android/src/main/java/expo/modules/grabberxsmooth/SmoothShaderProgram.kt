package expo.modules.grabberxsmooth

import android.opengl.GLES20
import android.util.Log
import androidx.media3.common.GlTextureInfo
import androidx.media3.common.util.GlProgram
import androidx.media3.common.util.GlUtil
import androidx.media3.common.util.UnstableApi
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.concurrent.CancellationException
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Future
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToLong

private class Cap(val load: Double, val at: Long)

private data class TierSpec(
  val superOpt: String,
  val analyseOpt: String,
  val smoothOpt: String,
  val halfSearch: Boolean,
)

/**
 * One opened open-svpflow, for one size and source rate. The program's thread holds it from opening to [close], and each
 * frame being drawn on a worker holds it too, so the library is freed only once nothing is using it any more: a frame
 * still being drawn when the program lets go would otherwise read freed memory and take the app down with it.
 */
internal class Engine(
  private val handle: Long,
  val source: Rate,
  val width: Int,
  val height: Int,
  val output: Rate,
  val tier: Int,
  val cacheKey: SvpCacheKey? = null,
) {
  /** How many source frames one smoothed frame advances. */
  val step: Double = source.fps / output.fps
  val bytes: Int = width * height + 2 * (width / 2) * (height / 2)
  val spare = ConcurrentLinkedQueue<ByteBuffer>()
  /** Nanoseconds workers spent drawing since it was last looked at, all of them together. */
  val busy = AtomicLong()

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
    val start = System.nanoTime()
    try {
      SmoothNative.render(handle, n, into)
    } finally {
      busy.addAndGet(System.nanoTime() - start)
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

/**
 * Lock-free handoff of one computed frame buffer between a worker and the GL thread, so an abandoned or timed-out job
 * always returns its direct ByteBuffer to [Engine.spare] without blocking the GL thread.
 */
internal class FrameJob(val engine: Engine) {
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

/** A smoothed frame on its way. Without a job it is the source frame itself. */
internal class FrameTick(source: Long, timeUs: Long, val between: Boolean = false, val job: FrameJob? = null) : Tick(source, timeUs)

/**
 * Smooth motion in ExoPlayer's effect chain. Each decoded frame is read back and handed to open-svpflow, whose frames
 * are computed on worker threads and go out on a steady clock. Anything it can't keep up with steps down cleanly or
 * passes the video through at its native rate without blocking playback.
 */
@UnstableApi
internal class SmoothShaderProgram(
  options: SmoothOptions,
  screenFps: Float,
  hdr: Boolean,
  gate: SmoothGate,
  offline: Boolean = false,
  knownRate: Rate? = null,
  recorder: LiveRecorder? = null,
  heat: () -> Heat = { Heat.UNKNOWN },
) : SmoothingProgram<FrameTick, Engine>(options, screenFps, hdr, gate, offline, knownRate, recorder, heat) {
  override val tag = "GrabberxSmooth"
  // Four bytes a texel in `pack`, and two chroma rows side by side: widths in eights, heights in fours.
  override val alignWidth = 8
  override val alignHeight = 4
  override val threads = WORKERS
  override val overflow = 16

  private var engine: Engine? = null
  /** Whether we already gave a warm engine open one brief frame-0 hold for this video size. */
  private var waitedOpen = false
  /** Whether the engine being opened in place of this one is wanted because frames came late. */
  private var replacingLate = false
  private var readBack: ByteBuffer? = null
  private var pack: GlProgram? = null
  /** Where `pack` writes a frame as 4:2:0: a quarter of its width, four bytes a texel, one and a half times its height. */
  private var packed: GlTextureInfo? = null
  private var convert: GlProgram? = null
  private val planes = IntArray(3)
  private var planeWidth = 0
  private var planeHeight = 0

  // Only what changes the cost of a frame: the frame rate and method don't, and a cap learnt for one holds for another.
  private val settingsKey = "${options.superOpt}|${options.analyseOpt}|${options.halfSearch}|${options.maxShort}"

  override fun process(input: GlTextureInfo, timeUs: Long): Boolean {
    val current = readyEngine() ?: return false
    feed(current, input, timeUs)
    return true
  }

  override fun sourceTick(index: Long, timeUs: Long) = FrameTick(index, timeUs)

  /** Progressive ramp-up on startup/loop so the first smoothed frames emit in ~90 ms instead of stalling for 330 ms. */
  private fun effectiveBehind(engine: Engine): Int {
    val full = behind(engine)
    return if (offline) full else minOf(full, maxOf(1, framesSinceStart))
  }

  override fun neededSource(tick: FrameTick) = engine?.let { tick.source + LOOKAHEAD + effectiveBehind(it) }

  override fun hasEngine() = engine != null

  override fun activeTier(): Int = engine?.tier ?: 0

  override fun targetFpsNow(): Double = engine?.output?.fps ?: super.targetFpsNow()

  override fun closeEngine() {
    engine?.close()
    engine = null
  }

  override fun closeOpened(value: Engine) = value.close()

  override fun keptLimit() = engine?.let { maxOf(KEPT, behind(it) + LOOKAHEAD + 4) } ?: KEPT

  override fun tierCosts() = TIER_COSTS

  override fun discard(tick: FrameTick) {
    tick.job?.abandon()
  }

  override fun finish() {
    engine?.let { schedule(it, everything = true) }
  }

  override fun resized() {
    waitedOpen = false
    packed?.release()
    packed = null
    readBack = null
  }

  override fun releaseGl() {
    pack?.delete()
    convert?.delete()
    packed?.release()
    if (planes[0] != 0) GLES20.glDeleteTextures(3, planes, 0)
  }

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
    if (offline && hdr && !broken) abort("HDR videos aren't smoothed on this phone")
    if (broken || hdr) return null
    if (!gate.active) {
      stop()
      return null
    }
    if (yieldsToExport()) return null
    val rate = meter.rate() ?: return engine
    val worthIt =
      if (options.target == 0) 2.0 / speed > 1.0 + 1e-3 && rate.fps * 2 <= screenFps + 1
      else rate.fps < wantedFps(rate) - 0.5
    if (!worthIt) {
      if (offline && !broken) abort("This video doesn't need smoothing at these settings")
      stop()
      return null
    }
    if (pausedForLoad || tooHot()) return null
    engine?.let { current ->
      if (abs(current.source.fps - rate.fps) / current.source.fps < 0.08) {
        replacing?.takeIf { it.future.isDone }?.let { pending ->
          replacing = null
          try {
            swapEngine(pending.future.get())
          } catch (e: Exception) {
            Log.w(tag, "couldn't change open-svpflow tier; keeping native rate", e)
            enterPassthrough()
          }
        }
        return engine
      }
      stop()
    }
    // Opening compiles the graphics card's programs, so it happens beside the video, which keeps playing.
    val pending = opening ?: startOpening(rate, initialTier(rate)).also { opening = it }
    // Once open-svpflow programs are warm, hold frame 0 briefly so startup doesn't leak a burst of unsmoothed frames.
    if (!pending.future.isDone && !offline) {
      if (waitedOpen || !warmed) return null
      waitedOpen = true
      try {
        pending.future.get(WARM_OPEN_WAIT_MS, TimeUnit.MILLISECONDS)
      } catch (_: TimeoutException) {
        return null
      } catch (_: InterruptedException) {
        Thread.currentThread().interrupt()
        return null
      } catch (_: Exception) {
        // Handled below so engine failures fall back cleanly to passthrough.
      }
    }
    opening = null
    return try {
      pending.future.get().also { opened ->
        ensureWorkBuffers()
        engine = opened
        governor?.opened(opened.tier)
        adopt(warmNs())
        val load = videoLoad(opened.source.fps, opened.output.fps)
        if (load >= capFor(opened.tier) && canThin(opened.step)) stride = 2
        restart(resetTimestamps = false)
      }
    } catch (e: Exception) {
      fail("open-svpflow didn't start", e)
      null
    }
  }

  private fun startOpening(rate: Rate, tier: Int): Opening<Engine> {
    val (w, h) = workWidth to workHeight
    return open(tier) { openEngine(rate, w, h, tier) }
  }

  private fun svpCacheKey(rate: Rate, width: Int, height: Int, tier: Int): SvpCacheKey {
    val spec = tierSpec(tier, rate)
    return SvpCacheKey(width, height, rate.num, rate.den, spec.superOpt, spec.analyseOpt, spec.smoothOpt, spec.halfSearch, tier)
  }

  private fun openEngine(rate: Rate, width: Int, height: Int, tier: Int): Engine {
    val spec = tierSpec(tier, rate)
    val key = SvpCacheKey(width, height, rate.num, rate.den, spec.superOpt, spec.analyseOpt, spec.smoothOpt, spec.halfSearch, tier)
    val handle = SmoothNative.open(width, height, rate.num, rate.den, spec.superOpt, spec.analyseOpt, spec.smoothOpt, spec.halfSearch, false)
    val described = try {
      SmoothNative.describe(handle)
    } catch (e: Throwable) {
      SmoothNative.close(handle)
      throw e
    }
    val (outWidth, outHeight, num, den) = described
    return Engine(handle, rate, outWidth.toInt(), outHeight.toInt(), Rate(num, den), tier, key)
  }

  /**
   * Weighted compute load for each second of watching: motion search runs per source frame and costs far more than
   * drawing one frame. Counted by the clock and not the video's time, so a cap learnt at one speed holds at another.
   */
  private fun videoLoad(sourceFps: Double, outputFps: Double): Double =
    workWidth.toDouble() * workHeight * (sourceFps * 4.0 + maxOf(0.0, outputFps - sourceFps)) * speed

  /** The smallest load lately found too slow for a tier. */
  private fun capFor(tier: Int): Double {
    val cap = tierCaps[settingsKey]?.getOrNull(tier) ?: return Double.MAX_VALUE
    return if (System.nanoTime() - cap.at > CAP_NS) Double.MAX_VALUE else cap.load
  }

  private fun warmNs(): Long = if (warmed) WARMED_NS else WARM_NS

  private fun initialTier(rate: Rate): Int {
    // A file is made at the settings asked for, however slow they were for playing.
    val governor = governor ?: return 0
    return governor.first(learnedTier(rate))
  }

  private fun learnedTier(rate: Rate): Int {
    if (!tierCaps.containsKey(settingsKey)) return 0
    val outFps = wantedFps(rate)
    val load = videoLoad(rate.fps, outFps)
    val maxTier = if ((rate.fps / outFps) * 2 <= 0.5 + 1e-6) 2 else MAX_ENGINE_TIER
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
    return ((from + 1)..maxTier).firstOrNull { tierSpec(it, rate) != current }
  }

  private fun heavierEngineTier(from: Int, rate: Rate): Int? {
    val current = tierSpec(from, rate)
    return (from - 1 downTo 0).firstOrNull { tierSpec(it, rate) != current }
  }

  /**
   * "Double" asks for a rate relative to the video's, 2 / speed, which the app can't cap before the video's own rate is
   * known, so it is capped here like the other targets.
   */
  private fun smoothOpt(rate: Rate): String {
    if (options.target != 0 || rate.fps * 2 / speed <= options.maxFps) return options.smoothOpt
    return try {
      val capped = JSONObject().put("num", options.maxFps.toLong()).put("den", 1).put("abs", true)
      JSONObject(options.smoothOpt).put("rate", capped).toString()
    } catch (e: JSONException) {
      options.smoothOpt
    }
  }

  private fun feed(engine: Engine, input: GlTextureInfo, timeUs: Long) {
    ensureWorkBuffers()
    val frame = keep(input, timeUs, queue = false)
    engine.push(frame.index, readPlanes(frame.texture))
    pace(engine)

    // The first frame after a start or a seek shows at once; during a mid-video swap it queues behind draining frames.
    if (starting) {
      starting = false
      nextFrame = floor(frame.index / engine.step + 1e-6).toLong() + 1
      if (engine.width == workWidth && engine.height == workHeight) {
        if (ticks.isEmpty()) emitCopy(frame.texture, timeUs) else ticks.addLast(FrameTick(frame.index, timeUs))
      }
    }
    schedule(engine, everything = false)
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

  /**
   * Steps the compute tier down before frames come late and up again once there is room, by the governor, and down when
   * between-frames miss their deadline anyway. The other tier's engine opens beside the video.
   */
  private fun pace(engine: Engine) {
    if (govern(engine)) return
    // A card that draws nothing at all needs no longer look.
    val stalled = warmed && hits == 0 && misses >= STALLED_MISSES && replacing == null
    val badly = judge(stalled) ?: return
    if (replacing != null) return
    if (badly) rememberSlow(engine)
    stepDown(engine)
  }

  /** True when the governor had something changed. */
  private fun govern(engine: Engine): Boolean {
    val governor = governor ?: return false
    if (replacing != null) return false
    // As many draw at once as there are workers, so together they have that many times as long.
    measured(engine.tier, engine.busy.getAndSet(0).toDouble() / WORKERS, engine.source)
    val next = when (governor.next(thinned = stride > 1)) {
      Move.STOP -> {
        enterPassthrough(tooHot = true)
        return true
      }
      Move.LIGHTER -> nextEngineTier(engine.tier, engine.source, MAX_ENGINE_TIER)
      Move.HEAVIER -> {
        if (stride > 1) {
          thicken(engine.tier)
          return true
        }
        heavierEngineTier(engine.tier, engine.source)
      }
      null -> return false
    }
    // These settings may have nothing lighter or heavier to give.
    if (next == null) governor.settle() else replace(engine, next, late = false)
    return next != null
  }

  private fun replace(current: Engine, tier: Int, late: Boolean) {
    replacingLate = late
    replacing = startOpening(current.source, tier)
  }

  private fun stepDown(current: Engine) {
    // Prefer faster search/rendering at full output FPS first (tiers 1..2).
    if (current.tier < 2) {
      val next = nextEngineTier(current.tier, current.source, maxTier = 2)
      if (next != null) {
        replace(current, next, late = true)
        return
      }
    }
    // At tier 2+, thin output FPS when there is room (e.g. 30->120 down to 30->60), else try the lightest search tier.
    if (canThin(current.step)) {
      thin(current.tier)
      return
    }
    if (current.tier < MAX_ENGINE_TIER) {
      val next = nextEngineTier(current.tier, current.source, maxTier = MAX_ENGINE_TIER)
      if (next != null) {
        replace(current, next, late = true)
        return
      }
    }
    enterPassthrough()
  }

  private fun swapEngine(next: Engine) {
    drainToSourceTicks()
    engine?.close()
    engine = next
    governor?.let {
      // There was room for it again, so the next video may start with it.
      if (next.tier < it.tier) tierCaps[settingsKey]?.let { caps -> synchronized(caps) { caps[next.tier] = null } }
      it.moved(next.tier, late = replacingLate)
    }
    adopt(warmNs())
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
        ticks.addLast(FrameTick(source, timeUs))
        continue
      }
      // Never build an unbounded backlog when workers are saturated: skip the between-frame so native FPS stays smooth.
      if (between && queued >= maxQueued && !offline) {
        miss()
        continue
      }
      val job = FrameJob(engine)
      job.future = workers().submit<Unit> { compute(job, frame) }
      queued++
      ticks.addLast(FrameTick(source, timeUs, between, job))
    }
  }

  /** On a worker. */
  private fun compute(job: FrameJob, frame: Long) {
    val engine = job.engine
    var into: ByteBuffer? = null
    try {
      if (job.state.get() != 0) return
      into = engine.spare.poll() ?: ByteBuffer.allocateDirect(engine.bytes).order(ByteOrder.nativeOrder())
      into.clear()
      if (!engine.render((frame % Int.MAX_VALUE).toInt(), into)) {
        engine.spare.add(into)
        into = null
        job.state.compareAndSet(0, 2)
        return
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

  override fun emit(tick: FrameTick) {
    val engine = engine
    val source = source(tick.source)
    val job = tick.job
    if (job == null || engine == null) {
      job?.abandon()
      if (source != null) emitCopy(source, tick.timeUs)
      return
    }
    val graceNs = when {
      offline -> OFFLINE_WAIT_NS
      ending -> 0L
      // Right after start, seek, or loop wrap-around, wait briefly for worker threads so the initial decode burst
      // fills the output queue with smooth frames instead of abandoning jobs after 1 ms.
      framesSinceStart <= BURST_FRAMES -> BURST_WAIT_NS
      outstanding >= 3 -> 8_000_000L
      outstanding >= 1 -> 4_000_000L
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
      if (offline) {
        abort("open-svpflow took too long to draw a frame")
        return
      }
      miss()
      if (!tick.between && source != null) emitCopy(source, tick.timeUs) else standIn(tick.source, tick.timeUs)
      return
    }
    hit()
    warmed = true
    if (tick.timeUs > lastEmittedUs) {
      val output = outputFor(engine.width, engine.height)
      upload(engine, pixels)
      drawPlanes(output)
      send(output, tick.timeUs)
    }
    engine.spare.add(pixels)
  }

  /** A frame as open-svpflow takes it, converted on the graphics card so only its bytes are read back. */
  private fun readPlanes(source: GlTextureInfo): ByteBuffer {
    val target = packed!!
    render(pack!!, target) {
      setSamplerTexIdUniform("uTex", source.texId, 0)
      setFloatsUniform("uSize", floatArrayOf(source.width.toFloat(), source.height.toFloat()))
    }
    val pixels = readBack!!
    pixels.clear()
    GLES20.glReadPixels(0, 0, target.width, target.height, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, pixels)
    return pixels
  }

  private fun upload(engine: Engine, pixels: ByteBuffer) {
    val fresh = planeWidth != engine.width || planeHeight != engine.height
    if (planes[0] == 0) GLES20.glGenTextures(3, planes, 0)
    val tightAlign = (engine.width and 7) != 0
    if (tightAlign) GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 1)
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
    if (tightAlign) GLES20.glPixelStorei(GLES20.GL_UNPACK_ALIGNMENT, 4)
    planeWidth = engine.width
    planeHeight = engine.height
  }

  private fun drawPlanes(target: GlTextureInfo) {
    render(convert!!, target) {
      setSamplerTexIdUniform("uY", planes[0], 0)
      setSamplerTexIdUniform("uU", planes[1], 1)
      setSamplerTexIdUniform("uV", planes[2], 2)
    }
  }

  private companion object {
    /** Source frames after a pair's first that the search may look at. */
    const val LOOKAHEAD = 2
    /** Minimum kept source frames; grown dynamically for 60 fps sources. */
    const val KEPT = 12
    const val MAX_ENGINE_TIER = 3
    /** More apart than they likely are, as that depends on the settings: a tier is gone back to only with room to spare. */
    val TIER_COSTS = listOf(3.4, 2.25, 1.5, 1.0)
    /**
     * How long a new engine is left unjudged. Its first frames take up to a second while the graphics card's programs
     * build, and judging those stepped a video down to the lightest settings within four seconds.
     */
    const val WARM_NS = 2_000_000_000L
    /** Once the card's programs are built, a new engine needs far less time before it is judged. */
    const val WARMED_NS = 500_000_000L
    const val WARM_OPEN_WAIT_MS = 220L
    const val BURST_FRAMES = 8
    const val BURST_WAIT_NS = 25_000_000L
    @Volatile var warmed = false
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
