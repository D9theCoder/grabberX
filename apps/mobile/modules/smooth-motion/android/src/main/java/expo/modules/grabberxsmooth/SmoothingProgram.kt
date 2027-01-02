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
import java.util.Collections
import java.util.WeakHashMap
import java.util.concurrent.CancellationException
import java.util.concurrent.Executor
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.Future
import kotlin.math.abs
import kotlin.math.roundToInt
import kotlin.math.roundToLong

@UnstableApi
internal class SmoothEffect(
  private val options: SmoothOptions,
  private val screenFps: Float,
  private val gate: SmoothGate,
  /** Making a file instead of playing: every frame is waited for, and a failure fails it. */
  private val offline: Boolean = false,
  /** The video's frame rate when it is known beforehand, as it is when a file is made. */
  private val knownRate: Rate? = null,
) : GlEffect {
  init {
    if (!offline) ScreenGates.add(gate)
  }

  override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram {
    val maker = when {
      !options.onVulkan -> return SmoothShaderProgram(options, screenFps, useHdr, gate, offline, knownRate, null)
      options.engine == "rife4" -> RifeMaker(options, context.cacheDir, offline)
      else -> LsfgMaker(options, context.cacheDir)
    }
    return VulkanShaderProgram(options, screenFps, useHdr, gate, maker, offline, knownRate, null)
  }
}

/** Whether RIFE or LSFG draws the frames. Until the shaders of LSFG are here, open-svpflow stands in for it. */
internal val SmoothOptions.onVulkan: Boolean
  get() = engine == "rife4" || (engine == "lsfg" && lsfgShaders.isNotEmpty())

/**
 * The gates of the players that smooth for the screen. One that is active may hold an engine, playing or paused, so a
 * smooth copy is never made while any is: the two would share the graphics card, and LSFG's pipeline file.
 */
internal object ScreenGates {
  private val gates = Collections.synchronizedSet(Collections.newSetFromMap(WeakHashMap<SmoothGate, Boolean>()))

  fun add(gate: SmoothGate) {
    gates.add(gate)
  }

  fun anyActive(): Boolean = synchronized(gates) { gates.any { it.active } }
}

/**
 * Whether a smooth copy is being made, which a player about to open an engine for the screen waits for: it asks the copy
 * to stop and lets frames through as they are until it has.
 */
internal object ExportGate {
  @Volatile var running = false
  @Volatile var screenWaiting = false

  /** For a player about to open an engine: true while a copy is being made, which is then asked to stop. */
  fun holdsScreen(): Boolean {
    if (!running) return false
    screenWaiting = true
    return true
  }
}

/**
 * How many players for the screen hold an engine, or are opening one, whether on screen or waiting in the pool. A smooth
 * copy isn't made while any does: a paused player gets no frames, so it can hold an idle engine for a long while.
 */
internal object ScreenEngines {
  private val held = java.util.concurrent.atomic.AtomicInteger()

  fun any(): Boolean = held.get() > 0

  fun opened() {
    held.incrementAndGet()
  }

  fun closed() {
    held.updateAndGet { maxOf(0, it - 1) }
  }
}

/** Why the video on screen plays as it is although smoothing is on, for the viewer to say. Null while nothing is wrong. */
internal object SmoothTrouble {
  data class Trouble(val engine: String, val why: String)

  const val FAILED = "failed"

  @Volatile var now: Trouble? = null
    private set
  @Volatile var listener: ((Trouble?) -> Unit)? = null

  fun set(trouble: Trouble?) {
    if (now == trouble) return
    now = trouble
    listener?.invoke(trouble)
  }
}

/** When a player last had a frame smoothed on this phone, so making a smooth copy waits while one plays. */
internal object LiveSmoothing {
  @Volatile private var lastFrameNs = 0L

  fun mark() {
    lastFrameNs = System.nanoTime()
  }

  /** Whether a video was smoothed for the screen a moment ago. */
  fun recent(now: Long = System.nanoTime()): Boolean = lastFrameNs != 0L && now - lastFrameNs < QUIET_NS

  /** How long after the last smoothed frame playing counts as over. */
  private const val QUIET_NS = 3_000_000_000L
}

internal data class Rate(val num: Long, val den: Long) {
  val fps: Double get() = num.toDouble() / den
}

/** The source's frame rate, from the gaps between its frames, or `known` / `externalKnown` when given. */
internal class RateMeter(private val known: Rate? = null, private val externalKnown: () -> Rate? = { null }) {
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
    if (known != null) return known
    if (gaps.size >= 6) return of(1_000_000.0 / gaps.sorted()[gaps.size / 2])
    // Fast path: container format already gave a frame rate on frame 0 until enough real frame gaps confirm it.
    externalKnown()?.let { return it }
    // Fast lock-in: if the first 3 gaps agree within 10% and match a standard rate, don't wait for 6 frames.
    if (gaps.size in 3..5) {
      val sorted = gaps.sorted()
      val median = sorted[sorted.size / 2]
      if (median > 0 && sorted.last() - sorted.first() <= median / 10) {
        commonOrNull(1_000_000.0 / median)?.let { return it }
      }
    }
    return null
  }

  companion object {
    /** The common rate `fps` is, within a fraction of a percent, or null when it is none of them. */
    fun commonOrNull(fps: Double): Rate? = COMMON.minBy { abs(it.fps - fps) }.takeIf { abs(it.fps - fps) / fps < 0.004 }

    /** The common rate nearest `fps`, or `fps` itself to a thousandth when none is near. */
    fun of(fps: Double): Rate {
      val common = COMMON.minBy { abs(it.fps - fps) }
      return if (abs(common.fps - fps) / fps < 0.004) common else Rate((fps * 1000).roundToLong(), 1000)
    }

    private val COMMON = listOf(
      Rate(24000, 1001), Rate(24, 1), Rate(25, 1), Rate(30000, 1001), Rate(30, 1),
      Rate(48, 1), Rate(50, 1), Rate(60000, 1001), Rate(60, 1),
    )
  }
}

/** An engine being opened on a worker. Abandoned, it closes what it opens instead of handing it over. */
internal class Opening<O : Any>(private val close: (O) -> Unit) {
  lateinit var future: Future<O>
  private var opened: O? = null
  private var abandoned = false

  /** On the worker, once it has opened. */
  @Synchronized
  fun keep(value: O): O {
    if (abandoned) {
      close(value)
      throw CancellationException("no longer wanted")
    }
    opened = value
    return value
  }

  /** On the program's thread. Never waits: what is still opening is closed by the worker when it is done. */
  @Synchronized
  fun abandon() {
    abandoned = true
    future.cancel(false)
    opened?.let(close)
    opened = null
  }
}

/** A frame on its way out: at `timeUs`, after source frame `source`. */
internal open class Tick(val source: Long, val timeUs: Long)

internal class Kept(val index: Long, val timeUs: Long, val texture: GlTextureInfo)

/**
 * What both smoothing programs share: the frames kept, the frames queued to go out on a steady clock, the textures
 * they are drawn into. A subclass says how a source frame becomes queued frames ([process]) and how one of those is
 * drawn ([emit]). Smoothing runs as it was asked for, however slow or hot the phone: a frame that isn't ready in time is
 * left out, and nothing is made lighter or switched off.
 */
@UnstableApi
internal abstract class SmoothingProgram<T : Tick, O : Any>(
  protected val options: SmoothOptions,
  protected val screenFps: Float,
  protected val hdr: Boolean,
  protected val gate: SmoothGate,
  /** Making a file: frames are waited for, never left out, and a failure stops the file instead of passing frames through. */
  protected val offline: Boolean = false,
  knownRate: Rate? = null,
  private val recorder: LiveRecorder? = null,
) : GlShaderProgram {
  private var inputListener: GlShaderProgram.InputListener = object : GlShaderProgram.InputListener {}
  private var outputListener: GlShaderProgram.OutputListener = object : GlShaderProgram.OutputListener {}
  private var errorListener = GlShaderProgram.ErrorListener { }
  private var errorExecutor = Executor { it.run() }

  private var pool: ExecutorService? = null
  protected val meter = RateMeter(knownRate) { if (offline) null else gate.knownRate }
  protected var opening: Opening<O>? = null
  protected var broken = false

  private var width = 0
  private var height = 0
  /** The size frames are smoothed at: the video's, scaled down to the size limit. */
  protected var workWidth = 0
    private set
  protected var workHeight = 0
    private set
  private var copy: GlProgram? = null

  protected val kept = ArrayDeque<Kept>()
  private val spareTextures = ArrayDeque<GlTextureInfo>()
  private val free = ArrayDeque<GlTextureInfo>()
  private val used = ArrayList<GlTextureInfo>()
  protected val ticks = ArrayDeque<T>()

  protected var nextIndex = 0L
  protected var nextFrame = 0L
  protected var starting = true
  /** Source frames processed since the last start, seek, or loop — used to ramp up buffering without a startup stall. */
  protected var framesSinceStart = 0
  private var passTracked = false
  private var wasActive = false
  private var lastInputUs = Long.MIN_VALUE
  private var wanting = false
  protected var ending = false
    private set
  protected var lastEmittedUs = Long.MIN_VALUE
    private set

  protected val speed = if (options.speed > 0) options.speed else 1.0

  protected abstract val tag: String
  /** The multiples a smoothed picture's width and height are rounded to. */
  protected abstract val alignWidth: Int
  protected abstract val alignHeight: Int
  protected abstract val threads: Int
  /** Source frames behind the oldest queued frame that are still drawn from. */
  protected open val heldSources = 0
  /** How far past [keptLimit] frames are kept for queued frames before they are taken anyway. */
  protected abstract val overflow: Int

  /** Queues the frames that go with one more source frame; false while frames go through as they are. */
  protected abstract fun process(input: GlTextureInfo, timeUs: Long): Boolean
  /** A queued source frame, shown as it is. */
  protected abstract fun sourceTick(index: Long, timeUs: Long): T
  protected abstract fun emit(tick: T)
  /** The source frame that must have arrived before `tick` goes out; null when it may go now. */
  protected abstract fun neededSource(tick: T): Long?
  protected abstract fun hasEngine(): Boolean
  protected abstract fun closeEngine()
  protected abstract fun closeOpened(value: O)
  /** Most source frames kept at once. */
  protected abstract fun keptLimit(): Int
  /** Gives back what a queued frame holds. */
  protected abstract fun discard(tick: T)
  /** Current smoothed output frame rate, or 0 if not yet known. */
  protected open fun targetFpsNow(): Double = meter.rate()?.let(::wantedFps) ?: 0.0
  /** Queues what is still missing when the stream ends. */
  protected open fun finish() = Unit
  protected open fun resized() = Unit
  protected open fun releaseGl() = Unit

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
    val onScreen = !offline && gate.active
    if (onScreen && !wasActive && !broken) SmoothTrouble.set(null)
    wasActive = onScreen
    if (onScreen) LiveSmoothing.mark()
    guard(presentationTimeUs) {
      configure(inputTexture.width, inputTexture.height)
      meter.add(presentationTimeUs)
      // Detect loop wrap-around when ExoPlayer loops without calling signalEndOfCurrentInputStream().
      if (!offline && lastEmittedUs > 500_000L && presentationTimeUs in 0L..LiveCaptureTracker.START_TOLERANCE_US) {
        recorder?.finishPass()
        passTracked = false
      }
      // Frames that are earlier than the last one shown are left out, which would be all of them from here on.
      if (!offline && startedOver(presentationTimeUs, lastInputUs)) {
        drop()
        restart(resetTimestamps = true)
      }
      lastInputUs = presentationTimeUs
      val smoothed = process(inputTexture, presentationTimeUs)
      if (!offline && recorder != null && !passTracked) {
        passTracked = true
        recorder.startPass(
          spec = gate.captureSpec,
          width = workWidth,
          height = workHeight,
          fps = targetFpsNow(),
          firstTimeUs = presentationTimeUs,
          speed = speed,
          engineReady = smoothed && hasEngine(),
        )
      }
      if (!smoothed) {
        recorder?.taint()
        // Behind frames still draining after a switch of engine, so none is dropped or reordered.
        if (ticks.isEmpty()) emitCopy(inputTexture, presentationTimeUs) else keep(inputTexture, presentationTimeUs, queue = true)
      } else {
        framesSinceStart++
      }
    }
    inputListener.onInputFrameProcessed(inputTexture)
    wanting = true
    guard(presentationTimeUs) { pump() }
    countEngine()
  }

  override fun releaseOutputFrame(outputTexture: GlTextureInfo) {
    val index = used.indexOfFirst { it.texId == outputTexture.texId }
    if (index < 0) return
    free.addLast(used.removeAt(index))
    guard(C.TIME_UNSET) { pump() }
    countEngine()
  }

  override fun signalEndOfCurrentInputStream() {
    guard(C.TIME_UNSET) {
      finish()
      ending = true
      pump()
    }
    countEngine()
  }

  /** Whether this player is counted among those holding an engine (`ScreenEngines`). */
  private var counted = false

  /** Brings `ScreenEngines` up to date with this player, after anything that can open or close its engine. */
  private fun countEngine(holding: Boolean = !offline && (hasEngine() || opening != null)) {
    if (holding == counted) return
    counted = holding
    if (holding) ScreenEngines.opened() else ScreenEngines.closed()
  }

  override fun flush() {
    recorder?.abortCurrent()
    passTracked = false
    drop()
    free.addAll(used)
    used.clear()
    restart(resetTimestamps = true)
    wanting = false
    ending = false
    inputListener.onFlush()
    inputListener.onReadyToAcceptInputFrame()
    countEngine()
  }

  override fun release() {
    try {
      recorder?.abortCurrent()
      passTracked = false
      drop()
      close()
      pool?.shutdown()
      pool = null
      copy?.delete()
      for (texture in free + used + spareTextures + kept.map { it.texture }) texture.release()
      releaseGl()
    } catch (e: GlUtil.GlException) {
      throw VideoFrameProcessingException(e)
    } finally {
      countEngine(holding = false)
    }
  }

  /**
   * For a player for the screen, before it smooths: while a smooth copy is being made it asks the copy to stop and lets
   * go of any engine it holds, so frames go through as they are until the copy has stopped. True then. A player taken
   * back from the pool with its engine still open comes here too, as it checks before every frame.
   */
  protected fun yieldsToExport(): Boolean {
    if (offline || !ExportGate.holdsScreen()) return false
    stop()
    return true
  }

  private inline fun guard(timeUs: Long, block: () -> Unit) {
    try {
      block()
    } catch (e: GlUtil.GlException) {
      val error = VideoFrameProcessingException.from(e, timeUs)
      errorExecutor.execute { errorListener.onError(error) }
    }
  }

  protected fun workers(): ExecutorService = pool ?: Executors.newFixedThreadPool(threads).also { pool = it }

  protected fun open(make: () -> O): Opening<O> = Opening(::closeOpened).also { slot ->
    slot.future = workers().submit<O> { slot.keep(make()) }
  }

  /** Stops smoothing for now: the frames queued go out as they are and the engine closes. */
  protected fun stop() {
    if (!hasEngine() && opening == null) return
    drainToSourceTicks()
    close()
  }

  /** The frame rate asked for from a video at `source`. */
  protected fun wantedFps(source: Rate): Double {
    val wanted = if (options.target == 0) source.fps * 2 / speed else minOf(options.target.toDouble(), screenFps.toDouble()) / speed
    return minOf(options.maxFps, wanted)
  }

  private fun configure(inputWidth: Int, inputHeight: Int) {
    if (copy == null) copy = program(COPY_SHADER)
    if (inputWidth == width && inputHeight == height) return
    drop()
    close()
    meter.reset()
    for (texture in kept.map { it.texture } + spareTextures) texture.release()
    kept.clear()
    spareTextures.clear()
    width = inputWidth
    height = inputHeight
    val short = options.maxShort
    val scale = if (short <= 0) 1.0 else minOf(1.0, short.toDouble() / minOf(width, height), short * 16.0 / 9 / maxOf(width, height))
    workWidth = maxOf(alignWidth, (width * scale / alignWidth).roundToInt() * alignWidth)
    workHeight = maxOf(alignHeight, (height * scale / alignHeight).roundToInt() * alignHeight)
    resized()
  }

  /** Draws a source frame into a kept texture, at the working size; `queue` also sends it out as it is. */
  protected fun keep(input: GlTextureInfo, timeUs: Long, queue: Boolean): Kept {
    val index = nextIndex++
    val texture = spareTextures.removeFirstOrNull() ?: texture(workWidth, workHeight)
    draw(input, texture)
    val frame = Kept(index, timeUs, texture)
    kept.addLast(frame)
    if (queue) ticks.addLast(sourceTick(index, timeUs))
    val limit = keptLimit()
    while (kept.size > limit && (ticks.isEmpty() || kept.first().index < ticks.first().source - heldSources)) {
      spareTextures.addLast(kept.removeFirst().texture)
    }
    while (kept.size > limit + overflow) spareTextures.addLast(kept.removeFirst().texture)
    return frame
  }

  protected fun source(index: Long): GlTextureInfo? = kept.firstOrNull { it.index == index }?.texture

  private fun due(tick: T): Boolean {
    if (ending) return true
    val needed = neededSource(tick) ?: return true
    return needed <= (kept.lastOrNull()?.index ?: 0)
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
      recorder?.finishPass()
      passTracked = false
      restart(resetTimestamps = true)
      meter.jumped()
      outputListener.onCurrentOutputStreamEnded()
    }
    if (wanting && !ending && used.size < OUTPUTS && ticks.firstOrNull()?.let { due(it) } != true) {
      wanting = false
      inputListener.onReadyToAcceptInputFrame()
    }
  }

  /** How many smoothed frames the outputs downstream still hold. */
  protected val outstanding get() = used.size

  protected fun emitCopy(source: GlTextureInfo, timeUs: Long) {
    if (timeUs <= lastEmittedUs) return
    val output = outputFor(source.width, source.height)
    draw(source, output)
    send(output, timeUs)
  }

  /**
   * For a frame that wasn't drawn in time: source frame `index` in its place, when nothing was shown since it was due.
   * At a rate that isn't a multiple of the video's no smoothed frame falls on a source frame, so a card that is too slow
   * would otherwise show nothing at all.
   */
  protected fun standIn(index: Long, timeUs: Long) {
    val frame = kept.firstOrNull { it.index == index } ?: return
    if (frame.timeUs > lastEmittedUs) emitCopy(frame.texture, timeUs)
  }

  protected fun send(texture: GlTextureInfo, timeUs: Long) {
    if (!offline && recorder?.isRecording == true) {
      copy?.let { recorder.recordFrame(texture, timeUs, it) }
    }
    used.add(texture)
    lastEmittedUs = timeUs
    outputListener.onOutputFrameAvailable(texture, timeUs)
  }

  /**
   * Where a frame of `width` by `height` goes out. A file keeps one size throughout, the working size, which a player
   * doesn't need: a frame let through before smoothing starts would otherwise change the picture's size mid-file.
   */
  protected fun outputFor(width: Int, height: Int): GlTextureInfo =
    if (offline && workWidth > 0 && workHeight > 0) output(workWidth, workHeight) else output(width, height)

  protected fun output(width: Int, height: Int): GlTextureInfo {
    while (free.isNotEmpty()) {
      val texture = free.removeFirst()
      if (texture.width == width && texture.height == height) return texture
      texture.release()
    }
    return texture(width, height)
  }

  protected fun texture(width: Int, height: Int): GlTextureInfo {
    val id = GlUtil.createTexture(width, height, hdr)
    return GlTextureInfo(id, GlUtil.createFboForTexture(id), C.INDEX_UNSET, width, height)
  }

  protected fun program(fragment: String) = GlProgram(VERTEX_SHADER, fragment).apply {
    setBufferAttribute("aFramePosition", GlUtil.getNormalizedCoordinateBounds(), GlUtil.HOMOGENEOUS_COORDINATE_VECTOR_SIZE)
  }

  /** Runs `program` over the whole of `target`, after `uniforms` has set it up. */
  protected fun render(program: GlProgram, target: GlTextureInfo, uniforms: GlProgram.() -> Unit) {
    GlUtil.focusFramebufferUsingCurrentContext(target.fboId, target.width, target.height)
    program.use()
    program.uniforms()
    program.bindAttributesAndUniforms()
    GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
  }

  protected fun draw(source: GlTextureInfo, target: GlTextureInfo) {
    render(copy!!, target) { setSamplerTexIdUniform("uTex", source.texId, 0) }
  }

  /** A start, a seek or a new engine: nothing before it is a neighbour of what comes next. */
  protected fun restart(resetTimestamps: Boolean) {
    meter.jumped()
    if (ticks.isEmpty()) {
      for (frame in kept) spareTextures.addLast(frame.texture)
      kept.clear()
    }
    // Engines may cache by frame number, so numbers are never used twice for different pictures.
    nextIndex += 1000
    starting = true
    framesSinceStart = 0
    if (resetTimestamps) {
      lastEmittedUs = Long.MIN_VALUE
      lastInputUs = Long.MIN_VALUE
    }
  }

  /** Forgets the frames being computed. */
  protected fun drop() {
    for (tick in ticks) discard(tick)
    ticks.clear()
  }

  /** Turns the queued frames into the source frames alone, so a change of engine never drops or reorders one. */
  protected fun drainToSourceTicks() {
    drop()
    for (frame in kept) {
      if (frame.timeUs > lastEmittedUs) ticks.addLast(sourceTick(frame.index, frame.timeUs))
    }
  }

  protected fun trouble(why: String) {
    if (!offline && gate.active) SmoothTrouble.set(SmoothTrouble.Trouble(options.engine, why))
  }

  protected fun close() {
    opening?.abandon()
    opening = null
    closeEngine()
  }

  protected fun fail(what: String, cause: Exception) {
    broken = true
    drop()
    close()
    if (offline) {
      abort(what, cause)
      return
    }
    trouble(SmoothTrouble.FAILED)
    Log.w(tag, "$what; playing the video as it is", cause)
  }

  /** Making a file, which can't go on: it fails, rather than holding frames that aren't smoothed. */
  protected fun abort(what: String, cause: Exception? = null) {
    broken = true
    val error = if (cause == null) VideoFrameProcessingException(what) else VideoFrameProcessingException(what, cause)
    errorExecutor.execute { errorListener.onError(error) }
  }

  /** A frame that wasn't made in time is left out, so what is being recorded of this play isn't whole. */
  protected fun miss() {
    recorder?.taint()
  }

  protected companion object {
    const val OUTPUTS = 8
    /** The longest one frame is waited for while a file is made, far beyond what any frame takes. */
    const val OFFLINE_WAIT_NS = 120_000_000_000L

    private const val VERTEX_SHADER = """
attribute vec4 aFramePosition;
varying vec2 vTexCoord;
void main() {
  gl_Position = aFramePosition;
  vTexCoord = aFramePosition.xy * 0.5 + 0.5;
}
"""

    private const val COPY_SHADER = """
precision mediump float;
uniform sampler2D uTex;
varying vec2 vTexCoord;
void main() {
  gl_FragColor = texture2D(uTex, vTexCoord);
}
"""
  }
}
