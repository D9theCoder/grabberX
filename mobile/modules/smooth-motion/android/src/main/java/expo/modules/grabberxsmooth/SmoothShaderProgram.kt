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
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Executor
import java.util.concurrent.Executors
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import org.json.JSONException
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.floor
import kotlin.math.roundToInt
import kotlin.math.roundToLong

@UnstableApi
internal class SmoothEffect(private val options: SmoothOptions, private val screenFps: Float) : GlEffect {
  override fun toGlShaderProgram(context: Context, useHdr: Boolean): GlShaderProgram = SmoothShaderProgram(options, screenFps, useHdr)
}

private data class Rate(val num: Long, val den: Long) {
  val fps: Double get() = num.toDouble() / den
}

/** The source's frame rate, from the gaps between its frames. */
private class RateMeter {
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
private class Engine(private val handle: Long, val source: Rate, val width: Int, val height: Int, output: Rate) {
  /** How many source frames one smoothed frame advances. */
  val step: Double = source.fps / output.fps
  val bytes: Int = width * height + 2 * (width / 2) * (height / 2)
  val spare = ConcurrentLinkedQueue<ByteBuffer>()

  /** The program's own hold, plus one for each frame being drawn. */
  private val holds = AtomicInteger(1)
  private val closed = AtomicBoolean(false)

  /** Hands in a source frame. Only on the program's thread, which holds the engine until it closes it. */
  fun push(index: Long, rgba: ByteBuffer) = SmoothNative.push(handle, index, rgba)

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
private class Opening {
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

private class Kept(val index: Long, val timeUs: Long, val texture: GlTextureInfo)

/** A smoothed frame on its way. Without a job it is the source frame itself. */
private class Tick(val source: Long, val timeUs: Long, val job: Future<ByteBuffer>?)

/**
 * Smooth motion in ExoPlayer's effect chain. Each decoded frame is read back and handed to open-svpflow, whose frames
 * are computed on worker threads and go out on a steady clock. Anything it can't do passes the video through as it is.
 */
@UnstableApi
internal class SmoothShaderProgram(private val options: SmoothOptions, private val screenFps: Float, private val hdr: Boolean) : GlShaderProgram {
  private var inputListener: GlShaderProgram.InputListener = object : GlShaderProgram.InputListener {}
  private var outputListener: GlShaderProgram.OutputListener = object : GlShaderProgram.OutputListener {}
  private var errorListener = GlShaderProgram.ErrorListener { }
  private var errorExecutor = Executor { it.run() }

  private val workers = Executors.newFixedThreadPool(WORKERS)
  private val meter = RateMeter()
  private var opening: Opening? = null
  private var engine: Engine? = null
  private var broken = false

  private var width = 0
  private var height = 0
  /** The size frames are smoothed at: the video's, scaled down to the size limit. */
  private var workWidth = 0
  private var workHeight = 0
  private var readBack: ByteBuffer? = null

  private var copy: GlProgram? = null
  private var convert: GlProgram? = null
  private val planes = IntArray(3)
  private var planeWidth = 0
  private var planeHeight = 0

  private val kept = ArrayDeque<Kept>()
  private val spareTextures = ArrayDeque<GlTextureInfo>()
  private val free = ArrayDeque<GlTextureInfo>()
  private val used = ArrayList<GlTextureInfo>()
  private val ticks = ArrayDeque<Tick>()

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
      if (current == null) emitCopy(inputTexture, presentationTimeUs) else feed(current, inputTexture, presentationTimeUs)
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
    restart()
    wanting = false
    ending = false
    inputListener.onFlush()
    inputListener.onReadyToAcceptInputFrame()
  }

  override fun release() {
    drop()
    close()
    workers.shutdown()
    try {
      copy?.delete()
      convert?.delete()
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

  /** The engine for this video, or null while frames go through as they are. */
  private fun readyEngine(): Engine? {
    if (broken || hdr) return null
    val rate = meter.rate() ?: return engine
    val target = options.target
    val speed = if (options.speed > 0) options.speed else 1.0
    val worthIt =
      if (target == 0) 2.0 / speed > 1.0 + 1e-3 && rate.fps * 2 <= screenFps + 1
      else rate.fps < minOf(minOf(target.toDouble(), screenFps.toDouble()) / speed, MAX_SPEED_FPS) - 0.5
    if (!worthIt) return null
    engine?.let {
      if (abs(it.source.fps - rate.fps) / it.source.fps < 0.08) return it
      drop()
      close()
    }
    // Opening compiles the graphics card's programs, so it happens beside the video, which keeps playing.
    val pending = opening ?: Opening().also { slot ->
      val (width, height) = workWidth to workHeight
      slot.future = workers.submit<Engine> {
        val opened = open(rate, width, height)
        if (!slot.keep(opened)) throw CancellationException("no longer wanted")
        opened
      }
      opening = slot
    }
    if (!pending.future.isDone) return null
    opening = null
    return try {
      pending.future.get().also {
        engine = it
        restart()
      }
    } catch (e: Exception) {
      fail("open-svpflow didn't start", e)
      null
    }
  }

  private fun open(rate: Rate, width: Int, height: Int): Engine {
    val handle = SmoothNative.open(width, height, rate.num, rate.den, options.superOpt, options.analyseOpt, smoothOpt(rate), options.halfSearch, false)
    val described = try {
      SmoothNative.describe(handle)
    } catch (e: Throwable) {
      SmoothNative.close(handle)
      throw e
    }
    val (outWidth, outHeight, num, den) = described
    return Engine(handle, rate, outWidth.toInt(), outHeight.toInt(), Rate(num, den))
  }

  /**
   * "Double" asks for a rate relative to the video's, 2 / speed, which in slow motion is up to 20 smoothed frames for
   * each source frame, each drawn into a frame-sized buffer of its own. Capped like the other targets, so slow motion
   * never asks for more than a phone can keep in memory.
   */
  private fun smoothOpt(rate: Rate): String {
    if (options.target != 0) return options.smoothOpt
    val speed = if (options.speed > 0) options.speed else 1.0
    if (rate.fps * 2 / speed <= MAX_SPEED_FPS) return options.smoothOpt
    return try {
      val capped = JSONObject().put("num", MAX_SPEED_FPS.toLong()).put("den", 1).put("abs", true)
      JSONObject(options.smoothOpt).put("rate", capped).toString()
    } catch (e: JSONException) {
      options.smoothOpt
    }
  }

  private fun feed(engine: Engine, input: GlTextureInfo, timeUs: Long) {
    val index = nextIndex++
    val texture = spareTextures.removeFirstOrNull() ?: texture(workWidth, workHeight)
    draw(input, texture)
    kept.addLast(Kept(index, timeUs, texture))
    while (kept.size > KEPT) spareTextures.addLast(kept.removeFirst().texture)

    val pixels = readBack!!
    pixels.clear()
    GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, texture.fboId)
    GLES20.glReadPixels(0, 0, workWidth, workHeight, GLES20.GL_RGBA, GLES20.GL_UNSIGNED_BYTE, pixels)
    GlUtil.checkGlError()
    engine.push(index, pixels)

    // The first frame after a start or a seek shows at once; the clock runs on from it.
    if (starting) {
      starting = false
      nextFrame = floor(index / engine.step + 1e-6).toLong() + 1
      if (engine.width == workWidth && engine.height == workHeight) emitCopy(texture, timeUs)
    }
    schedule(engine, everything = false)
  }

  /** Starts computing every frame whose neighbours have all arrived. */
  private fun schedule(engine: Engine, everything: Boolean) {
    val newest = kept.lastOrNull()?.index ?: return
    while (true) {
      val position = nextFrame * engine.step
      val source = floor(position + 1e-6).toLong()
      val fraction = (position - source).coerceAtLeast(0.0)
      val between = fraction > 1e-6
      val needed = if (everything) source + (if (between) 1 else 0) else source + LOOKAHEAD
      if (needed > newest) return
      val frame = nextFrame++
      val first = kept.firstOrNull { it.index == source } ?: continue
      val second = kept.firstOrNull { it.index == source + 1 }
      val timeUs = if (second == null || !between) first.timeUs else first.timeUs + ((second.timeUs - first.timeUs) * fraction).roundToLong()
      // A frame that falls on a source frame is that frame, unless the engine draws at another size.
      val drawn = between || engine.width != workWidth || engine.height != workHeight
      val job = if (!drawn) null else workers.submit<ByteBuffer> {
        val into = engine.spare.poll() ?: ByteBuffer.allocateDirect(engine.bytes).order(ByteOrder.nativeOrder())
        into.clear()
        // Thrown away by `drop`, so nobody waits for a frame of an engine that is gone.
        if (!engine.render((frame % Int.MAX_VALUE).toInt(), into)) throw CancellationException("the engine was closed")
        into
      }
      ticks.addLast(Tick(source, timeUs, job))
    }
  }

  private fun due(tick: Tick): Boolean = ending || tick.source + LOOKAHEAD + BEHIND <= (kept.lastOrNull()?.index ?: 0)

  private fun pump() {
    while (used.size < OUTPUTS) {
      val tick = ticks.firstOrNull() ?: break
      // Held back one source frame, so it computes while the next one arrives instead of being waited for.
      if (!due(tick)) break
      ticks.removeFirst()
      emit(tick)
    }
    if (ending && ticks.isEmpty()) {
      ending = false
      restart()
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
    if (tick.job == null || engine == null) {
      if (source != null) emitCopy(source, tick.timeUs)
      return
    }
    val pixels = try {
      tick.job.get()
    } catch (e: Exception) {
      fail("open-svpflow couldn't draw a frame", e)
      if (source != null) emitCopy(source, tick.timeUs)
      return
    }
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
    if (copy == null) {
      copy = program(COPY_SHADER)
      convert = program(PLANES_SHADER)
    }
    // open-svpflow works on 4:2:0, which needs even sizes.
    val evenWidth = inputWidth and 1.inv()
    val evenHeight = inputHeight and 1.inv()
    if (evenWidth == width && evenHeight == height) return
    drop()
    close()
    meter.reset()
    for (texture in kept.map { it.texture } + spareTextures) texture.release()
    kept.clear()
    spareTextures.clear()
    width = evenWidth
    height = evenHeight
    val short = options.maxShort
    val scale = if (short <= 0) 1.0 else minOf(1.0, short.toDouble() / minOf(width, height), short * 16.0 / 9 / maxOf(width, height))
    workWidth = if (scale < 1) (width * scale / 2).roundToInt() * 2 else width
    workHeight = if (scale < 1) (height * scale / 2).roundToInt() * 2 else height
    readBack = ByteBuffer.allocateDirect(workWidth * workHeight * 4).order(ByteOrder.nativeOrder())
  }

  /** A start, a seek or a new engine: nothing before it is a neighbour of what comes next. */
  private fun restart() {
    meter.jumped()
    for (frame in kept) spareTextures.addLast(frame.texture)
    kept.clear()
    // open-svpflow caches by frame number, so numbers are never used twice for different pictures.
    nextIndex += 1000
    starting = true
    lastEmittedUs = Long.MIN_VALUE
  }

  /**
   * Forgets the frames being computed. Those not started never are; one already being drawn finishes on its worker,
   * which holds the engine until then, so nothing here waits and the engine may be closed straight after.
   */
  private fun drop() {
    for (tick in ticks) tick.job?.cancel(false)
    ticks.clear()
  }

  private fun close() {
    opening?.abandon()
    opening = null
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
    const val WORKERS = 4
    /** Source frames after a pair's first that the search may look at. */
    const val LOOKAHEAD = 2
    const val BEHIND = 1
    const val KEPT = 8
    const val OUTPUTS = 8
    const val MAX_SPEED_FPS = 240.0

    const val VERTEX_SHADER = """
attribute vec4 aFramePosition;
varying vec2 vTexCoord;
void main() {
  gl_Position = aFramePosition;
  vTexCoord = aFramePosition.xy * 0.5 + 0.5;
}
"""

    const val COPY_SHADER = """
precision mediump float;
uniform sampler2D uTex;
varying vec2 vTexCoord;
void main() {
  gl_FragColor = texture2D(uTex, vTexCoord);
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
