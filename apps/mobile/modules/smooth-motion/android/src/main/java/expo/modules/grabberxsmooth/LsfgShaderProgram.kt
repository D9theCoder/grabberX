package expo.modules.grabberxsmooth

import android.opengl.GLES20
import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.GlObjectsProvider
import androidx.media3.common.GlTextureInfo
import androidx.media3.common.VideoFrameProcessingException
import androidx.media3.common.util.GlProgram
import androidx.media3.common.util.GlUtil
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.GlShaderProgram
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import kotlin.math.ceil
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.roundToLong

/** How much of the network a tier runs. */
private data class LsfgQuality(val flowScale: Float, val performance: Boolean)

/** An opened LSFG for one picture size and quality, and the textures it shares with OpenGL. */
private class Lsfg(val handle: Long, val width: Int, val height: Int, val tier: Int) {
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

/** An engine being opened on the worker. Abandoned, it closes what it opens instead of handing it over. */
private class LsfgOpening(val tier: Int) {
  lateinit var future: Future<Long>
  private var opened = 0L
  private var abandoned = false

  @Synchronized
  fun keep(handle: Long): Long {
    if (abandoned) {
      LsfgNative.close(handle)
      return 0L
    }
    opened = handle
    return handle
  }

  @Synchronized
  fun abandon() {
    abandoned = true
    future.cancel(false)
    if (opened != 0L) LsfgNative.close(opened)
    opened = 0L
  }
}

private class LsfgKept(val index: Long, val timeUs: Long, val texture: GlTextureInfo)

/** A frame on its way out. Without a `slot` it is source frame `source` itself; with one, it lies `t` of the way there. */
private class LsfgTick(val source: Long, val timeUs: Long, val slot: Int, val number: Long, val t: Float)

/**
 * Smooth motion with LSFG, the frame generator in the user's own Lossless Scaling. Every frame stays on the graphics
 * card: it is drawn into a buffer Vulkan reads, and the frames Vulkan makes are drawn from buffers it wrote. Frames go
 * out on a steady clock, a source frame behind, so the card has that long to draw them; one not drawn in time is left
 * out rather than waited for, and a card that keeps missing steps down to lighter settings.
 */
@UnstableApi
internal class LsfgShaderProgram(
  private val options: SmoothOptions,
  private val screenFps: Float,
  private val hdr: Boolean,
  private val gate: SmoothGate,
  private val pipelineCache: String,
) : GlShaderProgram {
  private var inputListener: GlShaderProgram.InputListener = object : GlShaderProgram.InputListener {}
  private var outputListener: GlShaderProgram.OutputListener = object : GlShaderProgram.OutputListener {}
  private var errorListener = GlShaderProgram.ErrorListener { }
  private var errorExecutor = Executor { it.run() }

  private var worker: ExecutorService? = null
  private val meter = RateMeter()
  private var opening: LsfgOpening? = null
  private var replacing: LsfgOpening? = null
  private var engine: Lsfg? = null
  private var broken = false
  private var pausedForLoad = false

  private var width = 0
  private var height = 0
  private var workWidth = 0
  private var workHeight = 0
  private var copy: GlProgram? = null

  private val kept = ArrayDeque<LsfgKept>()
  private val spareTextures = ArrayDeque<GlTextureInfo>()
  private val free = ArrayDeque<GlTextureInfo>()
  private val used = ArrayList<GlTextureInfo>()
  private val ticks = ArrayDeque<LsfgTick>()

  /** How many source frames one smoothed frame advances. */
  private var step = 1.0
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
        if (ticks.isEmpty()) emitCopy(inputTexture, presentationTimeUs) else keep(inputTexture, presentationTimeUs, andQueue = true)
      } else {
        try {
          feed(current, inputTexture, presentationTimeUs)
        } catch (e: IllegalStateException) {
          fail("LSFG couldn't take a frame", e)
          emitCopy(inputTexture, presentationTimeUs)
        }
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
    try {
      close()
      worker?.shutdown()
      worker = null
      copy?.delete()
      for (texture in free + used + spareTextures + kept.map { it.texture }) texture.release()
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

  private fun worker(): ExecutorService = worker ?: Executors.newSingleThreadExecutor().also { worker = it }

  private val speed get() = if (options.speed > 0) options.speed else 1.0

  private fun outputFps(source: Rate): Double {
    val wanted = if (options.target == 0) source.fps * 2 / speed else minOf(options.target.toDouble(), screenFps.toDouble()) / speed
    return minOf(wanted, options.maxFps, source.fps * MAX_PER_SOURCE)
  }

  /**
   * Places for frames made and not yet shown. Those of one source frame still wait while the next one's are drawn, so
   * twice as many as are made of a source frame, about 8 MB each at 1080p.
   */
  private fun places(): Int = (2 * ceil(1 / step).toInt() + 2).coerceIn(MIN_PLACES, 2 * MAX_PER_SOURCE + 2)

  private fun quality(tier: Int): LsfgQuality {
    val own = LsfgQuality(options.lsfgFlowScale.toFloat(), options.lsfgPerformance)
    return when (tier) {
      0 -> own
      1 -> LsfgQuality(minOf(own.flowScale, 0.5f), true)
      else -> LsfgQuality(minOf(own.flowScale, 0.35f), true)
    }
  }

  /** The next tier that draws something lighter than `tier` does. */
  private fun lighterThan(tier: Int): Int? = ((tier + 1)..MAX_TIER).firstOrNull { quality(it) != quality(tier) }

  private fun learnedKey(out: Double) = "$workWidth x $workHeight ${out.roundToInt()} ${options.lsfgFlowScale} ${options.lsfgPerformance}"

  private fun initialTier(out: Double): Int {
    val learned = slowTiers[learnedKey(out)] ?: return 0
    return if (System.nanoTime() - learned.second > CAP_NS) 0 else learned.first
  }

  private fun open(tier: Int): LsfgOpening = LsfgOpening(tier).also { slot ->
    val (w, h) = workWidth to workHeight
    val quality = quality(tier)
    val places = places()
    slot.future = worker().submit<Long> {
      slot.keep(LsfgNative.create(w, h, quality.flowScale, quality.performance, places, options.lsfgShaders, pipelineCache))
    }
  }

  /** The engine for this video, or null while frames go through as they are. */
  private fun readyEngine(): Lsfg? {
    if (broken || hdr) return null
    val rate = meter.rate()
    val worthIt = rate != null && outputFps(rate) > rate.fps + 0.5 && (options.target != 0 || rate.fps * 2 <= screenFps + 1 || speed < 1)
    if (!gate.active || (rate != null && !worthIt)) {
      if (engine != null || opening != null || replacing != null) {
        drainToSourceTicks()
        close()
      }
      return null
    }
    if (rate == null) return engine
    if (pausedForLoad) return null
    val out = outputFps(rate)
    step = rate.fps / out
    engine?.let { current ->
      replacing?.takeIf { it.future.isDone }?.let { pending ->
        replacing = null
        val handle = result(pending)
        if (handle != 0L) swap(Lsfg(handle, current.width, current.height, pending.tier)) else enterPassthrough()
      }
      return engine
    }
    // Opening compiles the shaders, which takes seconds the first time, so it happens beside the video.
    val pending = opening ?: open(initialTier(out)).also { opening = it }
    if (!pending.future.isDone) return null
    opening = null
    val handle = result(pending)
    if (handle == 0L) {
      broken = true
      return null
    }
    val opened = attached(Lsfg(handle, workWidth, workHeight, pending.tier)) ?: return null
    engine = opened
    stride = 1
    resetPacing()
    warmUntil = System.nanoTime() + WARM_NS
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

  private fun result(pending: LsfgOpening): Long = try {
    pending.future.get()
  } catch (e: Exception) {
    Log.w(TAG, "LSFG didn't start", e)
    0L
  }

  private fun swap(next: Lsfg) {
    drainToSourceTicks()
    engine?.let(::retire)
    engine = attached(next) ?: return
    stride = 1
    resetPacing()
    warmUntil = System.nanoTime() + WARM_NS
    nextIndex += 1000
    starting = true
  }

  private fun keep(input: GlTextureInfo, timeUs: Long, andQueue: Boolean): LsfgKept {
    val index = nextIndex++
    val texture = spareTextures.removeFirstOrNull() ?: texture(workWidth, workHeight)
    draw(input, texture)
    val frame = LsfgKept(index, timeUs, texture)
    kept.addLast(frame)
    if (andQueue) ticks.addLast(LsfgTick(index, timeUs, slot = -1, number = 0, t = 1f))
    while (kept.size > KEPT && (ticks.isEmpty() || kept.first().index < ticks.first().source - 1)) spareTextures.addLast(kept.removeFirst().texture)
    while (kept.size > KEPT * 2) spareTextures.addLast(kept.removeFirst().texture)
    return frame
  }

  private fun feed(engine: Lsfg, input: GlTextureInfo, timeUs: Long) {
    val previous = kept.lastOrNull()
    val frame = keep(input, timeUs, andQueue = false)
    val (slot, target) = engine.nextInput()
    draw(frame.texture, target)
    val number = LsfgNative.push(engine.handle, slot, starting)

    // The first frame after a start or a seek shows at once; after a change of engine it queues behind the others.
    if (starting || previous == null || previous.index != frame.index - 1) {
      starting = false
      nextFrame = floor(frame.index / step + 1e-6).toLong() + 1
      if (ticks.isEmpty()) emitCopy(frame.texture, timeUs) else ticks.addLast(LsfgTick(frame.index, timeUs, -1, number, 1f))
      return
    }
    while (nextFrame * step <= frame.index + 1e-6) {
      val position = nextFrame * step
      if (nextFrame++ % stride != 0L) continue
      val t = (position - previous.index).toFloat()
      if (t >= 1 - SNAP) {
        ticks.addLast(LsfgTick(frame.index, timeUs, -1, number, 1f))
      } else if (t <= SNAP) {
        ticks.addLast(LsfgTick(previous.index, previous.timeUs, -1, number, 1f))
      } else {
        val made = LsfgNative.draw(engine.handle, t)
        val time = previous.timeUs + ((timeUs - previous.timeUs) * t.toDouble()).roundToLong()
        if (made < 0) misses++ else ticks.addLast(LsfgTick(frame.index, time, made, number, t))
      }
    }
    pace(engine)
  }

  private fun canThin(): Boolean = step * stride * 2 <= 0.5 + 1e-6

  private fun resetPacing() {
    watched = 0
    hits = 0
    misses = 0
    slowWindows = 0
  }

  private fun pace(engine: Lsfg) {
    if (System.nanoTime() < warmUntil) {
      watched = 0
      hits = 0
      misses = 0
      return
    }
    val stalled = hits == 0 && misses >= STALLED_MISSES
    if (++watched < WINDOW && !stalled) return
    val total = hits + misses
    val missRate = if (total == 0) 0.0 else misses.toDouble() / total
    val slow = stalled || (misses >= 3 && missRate >= 0.12)
    watched = 0
    hits = 0
    misses = 0
    slowWindows = if (slow) slowWindows + 1 else 0
    if (!slow || replacing != null) return
    val next = lighterThan(engine.tier)
    if (next != null) {
      // Remembered, so the next video starts where this one ended up.
      if (missRate >= 0.25 || slowWindows >= 2) slowTiers[learnedKey(meterOutput())] = next to System.nanoTime()
      replacing = open(next)
    } else if (canThin()) {
      stride *= 2
      resetPacing()
    } else {
      enterPassthrough()
    }
  }

  private fun meterOutput(): Double = meter.rate()?.let(::outputFps) ?: 0.0

  private fun enterPassthrough() {
    drainToSourceTicks()
    close()
    pausedForLoad = true
    resetPacing()
  }

  /** Turns the queued frames into the source frames alone, so a change of engine never drops or reorders one. */
  private fun drainToSourceTicks() {
    drop()
    for (frame in kept) {
      if (frame.timeUs > lastEmittedUs) ticks.addLast(LsfgTick(frame.index, frame.timeUs, -1, 0, 1f))
    }
  }

  /** A source frame goes out once the next has arrived, by when the frames before it have been drawn. */
  private fun due(tick: LsfgTick): Boolean = ending || engine == null || tick.source + HOLD <= (kept.lastOrNull()?.index ?: 0)

  private fun pump() {
    while (used.size < OUTPUTS) {
      val tick = ticks.firstOrNull() ?: break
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

  private fun source(index: Long) = kept.firstOrNull { it.index == index }?.texture

  private fun emit(tick: LsfgTick) {
    val current = engine
    if (tick.slot < 0 || current == null) {
      source(tick.source)?.let { emitCopy(it, tick.timeUs) }
      return
    }
    if (!LsfgNative.ready(current.handle, tick.slot)) {
      if (!ending) misses++
      LsfgNative.give(current.handle, tick.slot)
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
    if (!ending) hits++
  }

  private fun emitCopy(source: GlTextureInfo, timeUs: Long) {
    if (timeUs <= lastEmittedUs) return
    val output = output(source.width, source.height)
    draw(source, output)
    used.add(output)
    lastEmittedUs = timeUs
    outputListener.onOutputFrameAvailable(output, timeUs)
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
    if (copy == null) {
      copy = GlProgram(VERTEX_SHADER, COPY_SHADER).apply {
        setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE)
      }
    }
    if (inputWidth == width && inputHeight == height) return
    drop()
    close()
    meter.reset()
    pausedForLoad = false
    for (texture in kept.map { it.texture } + spareTextures) texture.release()
    kept.clear()
    spareTextures.clear()
    width = inputWidth
    height = inputHeight
    val short = options.maxShort
    val scale = if (short <= 0) 1.0 else minOf(1.0, short.toDouble() / minOf(width, height), short * 16.0 / 9 / maxOf(width, height))
    workWidth = (width * scale / 2).roundToInt() * 2
    workHeight = (height * scale / 2).roundToInt() * 2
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

  /** A start, a seek or a new engine: nothing before it is a neighbour of what comes next. */
  private fun restart(resetTimestamps: Boolean) {
    meter.jumped()
    if (ticks.isEmpty()) {
      for (frame in kept) spareTextures.addLast(frame.texture)
      kept.clear()
    }
    resetPacing()
    nextIndex += 1000
    starting = true
    if (resetTimestamps) lastEmittedUs = Long.MIN_VALUE
  }

  /** Gives back the frames being drawn; the card finishes them with nobody waiting. */
  private fun drop() {
    engine?.let { current ->
      for (tick in ticks) if (tick.slot >= 0) LsfgNative.give(current.handle, tick.slot)
    }
    ticks.clear()
  }

  private fun retire(old: Lsfg) {
    old.detach()
    // Closing waits for the card to finish, which the video shouldn't.
    worker().execute { LsfgNative.close(old.handle) }
  }

  private fun close() {
    opening?.abandon()
    opening = null
    replacing?.abandon()
    replacing = null
    engine?.let(::retire)
    engine = null
  }

  private fun fail(what: String, cause: Exception) {
    Log.w(TAG, "$what; playing the video as it is", cause)
    broken = true
    drop()
    close()
  }

  private companion object {
    const val TAG = "GrabberxLsfg"
    const val HOLD = 1
    const val KEPT = 6
    const val OUTPUTS = 8
    const val MAX_TIER = 2
    const val MIN_PLACES = 16
    /** The most frames made of one source frame, which only slow motion reaches. */
    const val MAX_PER_SOURCE = 20
    const val SNAP = 1e-3f
    const val WINDOW = 24
    const val STALLED_MISSES = 12
    const val WARM_NS = 500_000_000L
    const val CAP_NS = 5 * 60 * 1_000_000_000L

    /** The tier a size and frame rate was last found to need, and when. */
    val slowTiers = ConcurrentHashMap<String, Pair<Int, Long>>()
  }
}
