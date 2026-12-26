package expo.modules.grabberxsmooth

import android.content.Context
import android.media.MediaCodec
import android.media.MediaCodecInfo
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaMuxer
import android.net.Uri
import android.opengl.EGL14
import android.opengl.EGLConfig
import android.opengl.EGLContext
import android.opengl.EGLDisplay
import android.opengl.EGLExt
import android.opengl.EGLSurface
import android.opengl.GLES20
import android.util.Log
import android.view.Surface
import androidx.media3.common.GlTextureInfo
import androidx.media3.common.util.GlProgram
import androidx.media3.common.util.GlUtil
import androidx.media3.common.util.UnstableApi
import java.io.File
import java.nio.ByteBuffer
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

/**
 * Pure state machine deciding whether a live-recorded pass is clean enough to adopt as a smooth copy (or loop cache).
 * Separated from Android/MediaCodec so it can be unit tested on the JVM.
 */
internal class LiveCaptureTracker {
  enum class State { IDLE, RECORDING, DIRTY }

  var state: State = State.IDLE
    private set
  var frames: Int = 0
    private set
  private var lastTimeUs: Long = Long.MIN_VALUE

  /**
   * Starts tracking a new pass at `firstTimeUs`. Only passes that begin at the start of the video (`firstTimeUs <= 100ms`)
   * with full quality (`tier == 0`, `stride == 1`, `speed == 1.0`) and an active engine are eligible.
   */
  fun begin(firstTimeUs: Long, speed: Double, tier: Int, stride: Int, engineReady: Boolean): Boolean {
    frames = 0
    lastTimeUs = Long.MIN_VALUE
    val cleanStart = engineReady &&
      firstTimeUs in 0L..START_TOLERANCE_US &&
      kotlin.math.abs(speed - 1.0) < 1e-4 &&
      tier == 0 &&
      stride == 1
    state = if (cleanStart) State.RECORDING else State.DIRTY
    return cleanStart
  }

  /** Records a frame emitted at `timeUs`. Returns false if timestamps went backwards (seek/wrap) and marks the pass dirty. */
  fun onFrame(timeUs: Long, tier: Int, stride: Int): Boolean {
    if (state != State.RECORDING) return false
    if (tier != 0 || stride != 1 || timeUs <= lastTimeUs) {
      state = State.DIRTY
      return false
    }
    lastTimeUs = timeUs
    frames++
    return true
  }

  /** Any dropped/missed frame or load pause disqualifies the current pass so we never save a choppy copy. */
  fun taint() {
    if (state == State.RECORDING) state = State.DIRTY
  }

  /** Called when the video reaches its natural end (or loops cleanly). True if the pass is complete and worth saving. */
  fun canFinish(): Boolean = state == State.RECORDING && frames >= MIN_FRAMES

  fun reset() {
    state = State.IDLE
    frames = 0
    lastTimeUs = Long.MIN_VALUE
  }

  companion object {
    const val START_TOLERANCE_US = 100_000L
    const val MIN_FRAMES = 8
  }
}

/** What the player wants live-captured for the currently active video. */
internal data class LiveCaptureSpec(
  val key: String,
  val sourceUri: String,
  val headers: Map<String, String>,
  /** True to persist in CopyStore as a played smooth copy; false for a temporary short-loop acceleration file. */
  val persist: Boolean,
  val onCaptured: (key: String, uri: String, persisted: Boolean) -> Unit,
)

/**
 * Hardware-encoded live tee for `SmoothingProgram`.
 *
 * Captures the smoothed GL textures directly into Android's fixed-function H.264 encoder (`MediaCodec` input Surface)
 * as the video plays on screen — zero CPU readback, zero second GPU smoothing pass. When a pass completes cleanly from
 * start to end at 1× speed with zero missed frames, the original audio track is remuxed (packet copy, ~10 ms) on a
 * background thread and either adopted into `CopyStore` or handed back as a fast loop file.
 */
@UnstableApi
internal class LiveRecorder(
  private val context: Context,
  private val copies: Copies,
) {
  private val tracker = LiveCaptureTracker()
  private var activeSpec: LiveCaptureSpec? = null
  private var session: EncoderSession? = null

  val isRecording: Boolean get() = tracker.state == LiveCaptureTracker.State.RECORDING && session != null

  /** Starts a new capture pass if `spec` is set and the start conditions are clean. Called on the GL thread. */
  fun startPass(
    spec: LiveCaptureSpec?,
    width: Int,
    height: Int,
    fps: Double,
    firstTimeUs: Long,
    speed: Double,
    tier: Int,
    stride: Int,
    engineReady: Boolean,
  ) {
    abortCurrent()
    activeSpec = spec
    if (spec == null || width <= 0 || height <= 0 || fps <= 0.0) {
      tracker.reset()
      return
    }
    // Already persisted in CopyStore (or pinned): no need to record again.
    if (spec.persist && (copies.store.pinned(spec.key) || copies.playedIdentity(spec.key) != null)) {
      tracker.reset()
      return
    }
    if (!tracker.begin(firstTimeUs, speed, tier, stride, engineReady)) return
    session = runCatching { EncoderSession.open(context, width, height, fps) }
      .onFailure { Log.w(TAG, "Live smooth capture couldn't start: ${it.javaClass.simpleName}") }
      .getOrNull()
    if (session == null) tracker.taint()
  }

  /** Tees one already-smoothed GL texture into the hardware encoder Surface. Called on the GL thread. */
  fun recordFrame(texture: GlTextureInfo, timeUs: Long, tier: Int, stride: Int, copyProgram: GlProgram) {
    val current = session ?: return
    if (!tracker.onFrame(timeUs, tier, stride)) {
      abortCurrent()
      return
    }
    if (!current.drawFrame(texture, timeUs, copyProgram)) {
      tracker.taint()
      abortCurrent()
    }
  }

  /** Marks the current pass dirty (e.g. a dropped frame or tier step-down) and stops encoding it immediately. */
  fun taint() {
    tracker.taint()
    abortCurrent()
  }

  /**
   * Called when the video reaches its natural end (or loops). If the pass was clean, finalizes the H.264 file,
   * remuxes original audio on a background I/O thread, and adopts/notifies without blocking the GL thread.
   */
  fun finishPass() {
    val current = session
    val spec = activeSpec
    val ok = tracker.canFinish()
    session = null
    tracker.reset()
    if (current == null || spec == null || !ok) {
      current?.abort()
      return
    }
    // Detach EGL surface on GL thread, then signal EOS & remux off-thread so playback never stalls.
    current.detachGl()
    ioPool.execute {
      finalizeCapture(current, spec)
    }
  }

  /** Aborts any in-flight recording (seek, swipe away, release). Called on the GL thread. */
  fun abortCurrent() {
    session?.let { current ->
      session = null
      current.detachGl()
      ioPool.execute { current.abort() }
    }
  }

  private fun finalizeCapture(current: EncoderSession, spec: LiveCaptureSpec) {
    var videoOnly: File? = null
    var muxed: File? = null
    try {
      videoOnly = current.finish() ?: return
      val outDir = File(context.cacheDir, if (spec.persist) "smooth-live" else "smooth-loop").apply { mkdirs() }
      muxed = File(outDir, "cap-${seq.incrementAndGet()}.mp4")
      remuxWithAudio(videoOnly, spec.sourceUri, spec.headers, muxed)
      if (!muxed.isFile || muxed.length() == 0L) return
      if (spec.persist) {
        if (muxed.length() > copies.playedLimit()) return
        if (copies.adoptPhone(spec.key, muxed)) {
          spec.onCaptured(spec.key, "", true)
        }
      } else {
        // Keep the temp file for the active short-loop player; cleaned up on next loop capture or clearLoopCache.
        val kept = muxed
        muxed = null
        spec.onCaptured(spec.key, Uri.fromFile(kept).toString(), false)
      }
    } catch (error: Throwable) {
      Log.w(TAG, "Live smooth capture couldn't finish: ${error.javaClass.simpleName}")
    } finally {
      videoOnly?.delete()
      muxed?.delete()
    }
  }

  /** Combines the freshly encoded smoothed video track with the original file's audio track (pure packet copy). */
  private fun remuxWithAudio(videoFile: File, sourceUri: String, headers: Map<String, String>, output: File) {
    val videoExtractor = MediaExtractor()
    val audioExtractor = MediaExtractor()
    var muxer: MediaMuxer? = null
    try {
      videoExtractor.setDataSource(videoFile.path)
      val videoTrack = findTrack(videoExtractor, "video/")
      if (videoTrack < 0) return
      videoExtractor.selectTrack(videoTrack)
      val videoFormat = videoExtractor.getTrackFormat(videoTrack)

      var audioTrack = -1
      var audioFormat: MediaFormat? = null
      runCatching {
        audioExtractor.setDataSource(context, Uri.parse(sourceUri), headers)
        audioTrack = findTrack(audioExtractor, "audio/")
        if (audioTrack >= 0) {
          audioExtractor.selectTrack(audioTrack)
          audioFormat = audioExtractor.getTrackFormat(audioTrack)
        }
      }

      muxer = MediaMuxer(output.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
      val outVideo = muxer.addTrack(videoFormat)
      val outAudio = audioFormat?.let { runCatching { muxer.addTrack(it) }.getOrDefault(-1) } ?: -1
      muxer.start()

      copySamples(videoExtractor, muxer, outVideo)
      if (outAudio >= 0) copySamples(audioExtractor, muxer, outAudio)
      muxer.stop()
    } finally {
      runCatching { muxer?.release() }
      runCatching { videoExtractor.release() }
      runCatching { audioExtractor.release() }
    }
  }

  private fun findTrack(extractor: MediaExtractor, prefix: String): Int {
    for (i in 0 until extractor.trackCount) {
      if (extractor.getTrackFormat(i).getString(MediaFormat.KEY_MIME)?.startsWith(prefix) == true) return i
    }
    return -1
  }

  private fun copySamples(extractor: MediaExtractor, muxer: MediaMuxer, trackIndex: Int) {
    val buffer = ByteBuffer.allocate(256 * 1024)
    val info = MediaCodec.BufferInfo()
    while (true) {
      val size = extractor.readSampleData(buffer, 0)
      if (size < 0) break
      info.offset = 0
      info.size = size
      info.presentationTimeUs = extractor.sampleTime
      info.flags = extractor.sampleFlags
      muxer.writeSampleData(trackIndex, buffer, info)
      extractor.advance()
    }
  }

  companion object {
    private const val TAG = "GrabberxLiveRec"
    private val seq = AtomicInteger()
    private val ioPool = Executors.newSingleThreadExecutor { r ->
      Thread(r, "grabberx-live-rec").apply { isDaemon = true }
    }

    /** Removes any temporary short-loop files left in cacheDir. */
    fun clearLoopCache(context: Context) {
      ioPool.execute {
        File(context.cacheDir, "smooth-loop").deleteRecursively()
      }
    }
  }
}

/**
 * One active hardware H.264 `MediaCodec` + `MediaMuxer` + `EGLSurface` recording session.
 */
@UnstableApi
private class EncoderSession private constructor(
  private val codec: MediaCodec,
  private val inputSurface: Surface,
  private val outputFile: File,
  private val width: Int,
  private val height: Int,
) {
  private var eglDisplay: EGLDisplay = EGL14.EGL_NO_DISPLAY
  private var eglSurface: EGLSurface = EGL14.EGL_NO_SURFACE
  private val stopping = AtomicBoolean(false)
  private val aborted = AtomicBoolean(false)
  @Volatile private var drainError: Throwable? = null
  private val drainThread: Thread

  init {
    drainThread = Thread({ drainLoop() }, "grabberx-live-drain").apply {
      isDaemon = true
      start()
    }
  }

  /** Binds the encoder Surface to the current EGL context on first frame, then blits `texture` into it. */
  fun drawFrame(texture: GlTextureInfo, timeUs: Long, copyProgram: GlProgram): Boolean {
    if (drainError != null || stopping.get()) return false
    val display = EGL14.eglGetCurrentDisplay()
    val context = EGL14.eglGetCurrentContext()
    if (display == EGL14.EGL_NO_DISPLAY || context == EGL14.EGL_NO_CONTEXT) return false
    if (eglSurface == EGL14.EGL_NO_SURFACE) {
      val config = chooseRecordableConfig(display, context) ?: return false
      val surface = EGL14.eglCreateWindowSurface(display, config, inputSurface, intArrayOf(EGL14.EGL_NONE), 0)
      if (surface == null || surface == EGL14.EGL_NO_SURFACE) return false
      eglDisplay = display
      eglSurface = surface
    }

    val prevDraw = EGL14.eglGetCurrentSurface(EGL14.EGL_DRAW)
    val prevRead = EGL14.eglGetCurrentSurface(EGL14.EGL_READ)
    if (!EGL14.eglMakeCurrent(display, eglSurface, eglSurface, context)) return false
    return try {
      GLES20.glBindFramebuffer(GLES20.GL_FRAMEBUFFER, 0)
      GLES20.glViewport(0, 0, width, height)
      copyProgram.use()
      copyProgram.setSamplerTexIdUniform("uTex", texture.texId, 0)
      copyProgram.bindAttributesAndUniforms()
      GLES20.glDrawArrays(GLES20.GL_TRIANGLE_STRIP, 0, 4)
      EGLExt.eglPresentationTimeANDROID(display, eglSurface, timeUs * 1000L)
      EGL14.eglSwapBuffers(display, eglSurface)
    } catch (_: Throwable) {
      false
    } finally {
      EGL14.eglMakeCurrent(display, prevDraw, prevRead, context)
    }
  }

  /** Destroys the EGLSurface on the GL thread before handing off to the background finalizer. */
  fun detachGl() {
    if (eglSurface != EGL14.EGL_NO_SURFACE && eglDisplay != EGL14.EGL_NO_DISPLAY) {
      EGL14.eglDestroySurface(eglDisplay, eglSurface)
      eglSurface = EGL14.EGL_NO_SURFACE
    }
  }

  /** Signals EOS, waits for the drain thread to flush the MP4, and returns the completed video-only MP4. */
  fun finish(): File? {
    if (!stopping.compareAndSet(false, true)) return null
    return try {
      runCatching { codec.signalEndOfInputStream() }
      drainThread.join(10_000L)
      if (drainError != null || !outputFile.isFile || outputFile.length() == 0L) {
        outputFile.delete()
        null
      } else {
        outputFile
      }
    } finally {
      releaseCodec()
    }
  }

  fun abort() {
    aborted.set(true)
    stopping.set(true)
    runCatching { codec.signalEndOfInputStream() }
    runCatching { drainThread.join(2_000L) }
    releaseCodec()
    outputFile.delete()
  }

  private fun releaseCodec() {
    runCatching { codec.stop() }
    runCatching { codec.release() }
    runCatching { inputSurface.release() }
  }

  private fun drainLoop() {
    var muxer: MediaMuxer? = null
    var track = -1
    var started = false
    val info = MediaCodec.BufferInfo()
    try {
      while (!aborted.get()) {
        val index = codec.dequeueOutputBuffer(info, 25_000L)
        if (index == MediaCodec.INFO_TRY_AGAIN_LATER) {
          if (stopping.get()) continue
        } else if (index == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
          if (started) continue
          muxer = MediaMuxer(outputFile.path, MediaMuxer.OutputFormat.MUXER_OUTPUT_MPEG_4)
          track = muxer.addTrack(codec.outputFormat)
          muxer.start()
          started = true
        } else if (index >= 0) {
          val buf = codec.getOutputBuffer(index)
          if (buf != null && started && info.size > 0 && (info.flags and MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
            buf.position(info.offset)
            buf.limit(info.offset + info.size)
            muxer!!.writeSampleData(track, buf, info)
          }
          codec.releaseOutputBuffer(index, false)
          if ((info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0) break
        }
      }
      if (started && !aborted.get()) muxer?.stop()
    } catch (error: Throwable) {
      drainError = error
    } finally {
      runCatching { muxer?.release() }
    }
  }

  companion object {
    private const val EGL_RECORDABLE_ANDROID = 0x3142

    fun open(context: Context, width: Int, height: Int, fps: Double): EncoderSession {
      val dir = File(context.cacheDir, "smooth-live").apply { mkdirs() }
      val temp = File.createTempFile("live-", ".mp4", dir)
      val format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, width, height).apply {
        setInteger(MediaFormat.KEY_COLOR_FORMAT, MediaCodecInfo.CodecCapabilities.COLOR_FormatSurface)
        setInteger(MediaFormat.KEY_BIT_RATE, exportBitrate(width, height, fps))
        setInteger(MediaFormat.KEY_FRAME_RATE, fps.toInt().coerceIn(24, 240))
        setInteger(MediaFormat.KEY_I_FRAME_INTERVAL, 1)
      }
      val codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_VIDEO_AVC)
      var surface: Surface? = null
      try {
        codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE)
        surface = codec.createInputSurface()
        codec.start()
        return EncoderSession(codec, surface, temp, width, height)
      } catch (error: Throwable) {
        runCatching { surface?.release() }
        runCatching { codec.release() }
        temp.delete()
        throw error
      }
    }

    private fun chooseRecordableConfig(display: EGLDisplay, context: EGLContext): EGLConfig? {
      val attribs = intArrayOf(
        EGL14.EGL_RED_SIZE, 8,
        EGL14.EGL_GREEN_SIZE, 8,
        EGL14.EGL_BLUE_SIZE, 8,
        EGL14.EGL_ALPHA_SIZE, 8,
        EGL14.EGL_RENDERABLE_TYPE, EGL14.EGL_OPENGL_ES2_BIT,
        EGL_RECORDABLE_ANDROID, 1,
        EGL14.EGL_NONE,
      )
      val configs = arrayOfNulls<EGLConfig>(1)
      val num = IntArray(1)
      if (EGL14.eglChooseConfig(display, attribs, 0, configs, 0, 1, num, 0) && num[0] > 0) {
        return configs[0]
      }
      // Fallback: match the active context's config ID.
      val configId = IntArray(1)
      if (EGL14.eglQueryContext(display, context, EGL14.EGL_CONFIG_ID, configId, 0)) {
        val byId = intArrayOf(EGL14.EGL_CONFIG_ID, configId[0], EGL14.EGL_NONE)
        if (EGL14.eglChooseConfig(display, byId, 0, configs, 0, 1, num, 0) && num[0] > 0) {
          return configs[0]
        }
      }
      return null
    }
  }
}
