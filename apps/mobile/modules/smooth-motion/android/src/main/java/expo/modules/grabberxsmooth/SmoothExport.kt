package expo.modules.grabberxsmooth

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.hardware.display.DisplayManager
import android.media.MediaExtractor
import android.media.MediaFormat
import android.net.ConnectivityManager
import android.net.Uri
import android.os.BatteryManager
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.util.Log
import android.view.Display
import androidx.annotation.OptIn
import androidx.media3.common.MediaItem
import androidx.media3.common.util.Clock
import androidx.media3.common.util.UnstableApi
import androidx.media3.datasource.DataSourceBitmapLoader
import androidx.media3.datasource.DefaultDataSource
import androidx.media3.datasource.DefaultHttpDataSource
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory
import androidx.media3.transformer.Composition
import androidx.media3.transformer.DefaultAssetLoaderFactory
import androidx.media3.transformer.DefaultDecoderFactory
import androidx.media3.transformer.DefaultEncoderFactory
import androidx.media3.transformer.EditedMediaItem
import androidx.media3.transformer.Effects
import androidx.media3.transformer.ExportException
import androidx.media3.transformer.ExportResult
import androidx.media3.transformer.ProgressHolder
import androidx.media3.transformer.Transformer
import androidx.media3.transformer.VideoEncoderSettings
import java.io.File
import java.io.IOException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.roundToInt

/** What became of a try at making a smooth copy of a video on this phone. `word` is what the app is told. */
enum class ExportOutcome(val word: String) {
  KEPT("kept"),
  /** A video is being smoothed for the screen. Tried again once none is. */
  BUSY("busy"),
  /** Only while plugged in, and the phone isn't. */
  CHARGER("charger"),
  /** Only on a network that isn't metered, and the phone is on mobile data or the like. */
  WIFI("wifi"),
  /** The phone is too hot to take on more work now. */
  HOT("hot"),
  /** Stopped by a change of setting. */
  STOPPED("stopped"),
  /** Bigger than all the played smooth videos may take together. */
  TOO_BIG("tooBig"),
  /** Smoothing adds no frames to it at these settings. */
  NOT_NEEDED("notNeeded"),
  /** HDR, which the phone's smoothing passes through as it is. */
  UNSUPPORTED("unsupported"),
  /** Cached on purpose already, which is kept as it is. */
  PINNED("pinned"),
}

/** What keeps a smooth copy from being made now, if anything. Apart from Android so it can be tested. */
internal fun exportBlocker(
  chargingOnly: Boolean,
  pluggedIn: Boolean?,
  smoothingForScreen: Boolean,
  hot: Boolean,
  unmeteredOnly: Boolean = false,
  metered: Boolean? = null,
): ExportOutcome? = when {
  // First, so a copy never takes the graphics card from a video being watched.
  smoothingForScreen -> ExportOutcome.BUSY
  chargingOnly && pluggedIn != true -> ExportOutcome.CHARGER
  unmeteredOnly && metered != false -> ExportOutcome.WIFI
  hot -> ExportOutcome.HOT
  else -> null
}

/** The frames a second asked for of a video at `source`, as the programs work it out at 1×. */
internal fun wantedFps(options: SmoothOptions, source: Rate, screenFps: Float): Double {
  val wanted = if (options.target == 0) source.fps * 2 else minOf(options.target.toDouble(), screenFps.toDouble())
  return minOf(options.maxFps, wanted)
}

/** Whether smoothing a video at `source` at 1× adds frames, by the same test the programs make while it plays. */
internal fun worthSmoothing(options: SmoothOptions, source: Rate, screenFps: Float): Boolean {
  val wanted = wantedFps(options, source, screenFps)
  return if (options.engine == "lsfg" && options.lsfgShaders.isNotEmpty()) {
    minOf(wanted, source.fps * LSFG_MAX_PER_SOURCE) > source.fps + 0.5 && (options.target != 0 || source.fps * 2 <= screenFps + 1)
  } else if (options.target == 0) {
    source.fps * 2 <= screenFps + 1
  } else {
    source.fps < wanted - 0.5
  }
}

/** The shorter side a video of `width` by `height` is smoothed at, as the programs scale it. */
internal fun workShortSide(width: Int, height: Int, maxShort: Int): Int {
  val short = minOf(width, height)
  if (maxShort <= 0 || short <= 0) return short
  val scale = minOf(1.0, maxShort.toDouble() / short, maxShort * 16.0 / 9 / maxOf(width, height))
  return (short * scale).roundToInt()
}

/**
 * The bitrate a smooth copy is encoded at: Media3's own suggestion for a video of this size, at the frame rate it has
 * once smoothed rather than the original's, kept between 2 and 60 Mbit/s.
 */
internal fun exportBitrate(width: Int, height: Int, fps: Double): Int =
  (width.toDouble() * height * fps * 0.07 * 2).coerceIn(MIN_BITRATE.toDouble(), MAX_BITRATE.toDouble()).toInt()

private const val LSFG_MAX_PER_SOURCE = 20
private const val MIN_BITRATE = 2_000_000
private const val MAX_BITRATE = 60_000_000

/** What is known of a video before it is smoothed. */
internal class Probe(val width: Int, val height: Int, val rate: Rate?, val hdr: Boolean)

/**
 * Smooth copies this phone makes of the videos it smooths itself, one at a time, each kept among the played smooth
 * videos (`CopyStore.adopt`). A copy is made only while no video is smoothed for the screen, as both would share the
 * graphics card, and stops as soon as one is, or the phone is unplugged when that is the setting, or it runs hot.
 */
@OptIn(UnstableApi::class)
class PhoneExports(private val context: Context, private val copies: Copies) {
  private val running = AtomicBoolean(false)
  private val cancels = AtomicInteger()

  /** Stops the copy being made now. What was made of it is thrown away. */
  fun cancel() {
    cancels.incrementAndGet()
  }

  /**
   * Smooths the video at `uri` with `options` into a file and keeps it as `key`'s copy. Blocks until it is done or
   * stops, telling `progress` how far it is, 0 to 1. Throws when it fails.
   */
  fun export(
    uri: String,
    headers: Map<String, String>,
    key: String,
    options: SmoothOptions,
    chargingOnly: Boolean,
    unmeteredOnly: Boolean,
    progress: (Double) -> Unit,
  ): ExportOutcome {
    if (!running.compareAndSet(false, true)) return ExportOutcome.BUSY
    val asked = cancels.get()
    try {
      return make(uri, headers, key, options, Conditions(chargingOnly, unmeteredOnly), { cancels.get() != asked }, progress)
    } finally {
      running.set(false)
    }
  }

  /** What a copy waits for besides the screen. */
  private class Conditions(val chargingOnly: Boolean, val unmeteredOnly: Boolean)

  private fun blocker(conditions: Conditions): ExportOutcome? = exportBlocker(
    conditions.chargingOnly,
    pluggedIn(),
    ScreenGates.anyActive() || ScreenEngines.any() || LiveSmoothing.recent() || ExportGate.screenWaiting,
    hot(),
    conditions.unmeteredOnly,
    metered(),
  )

  private fun make(
    uri: String,
    headers: Map<String, String>,
    key: String,
    options: SmoothOptions,
    conditions: Conditions,
    cancelled: () -> Boolean,
    progress: (Double) -> Unit,
  ): ExportOutcome {
    val store = copies.store
    if (store.pinned(key)) return ExportOutcome.PINNED
    if (copies.playedIdentity(key) != null) return ExportOutcome.KEPT
    if (cancelled()) return ExportOutcome.STOPPED
    // A player that waited for the last copy has had its turn once none is being made.
    if (!ScreenGates.anyActive() && !ScreenEngines.any()) ExportGate.screenWaiting = false
    // Said before the screen is looked at, and a player says it is active before it looks here, so of a copy starting
    // and a player opening an engine at the same moment, at least one sees the other (both flags are volatile).
    ExportGate.running = true
    // Release any parked screen engines so the export has the GPU and Vulkan pipeline file to itself.
    EngineCache.evictAll()
    try {
      blocker(conditions)?.let { return it }
      return smooth(uri, headers, key, options, conditions, cancelled, progress)
    } finally {
      ExportGate.running = false
    }
  }

  private fun smooth(
    uri: String,
    headers: Map<String, String>,
    key: String,
    options: SmoothOptions,
    conditions: Conditions,
    cancelled: () -> Boolean,
    progress: (Double) -> Unit,
  ): ExportOutcome {
    val store = copies.store
    val screenFps = screenFps()
    val probe = runCatching { probe(uri, headers) }.onFailure { Log.w(TAG, "A video couldn't be looked at before smoothing: ${it.javaClass.simpleName}") }.getOrNull()
    if (probe?.hdr == true) return ExportOutcome.UNSUPPORTED
    if (probe?.rate != null && !worthSmoothing(options, probe.rate, screenFps)) return ExportOutcome.NOT_NEEDED

    val folder = File(context.cacheDir, "smooth-export").apply {
      deleteRecursively()
      mkdirs()
    }
    val output = File(folder, "copy.mp4")
    val thread = HandlerThread("grabberx-export").apply { start() }
    val handler = Handler(thread.looper)
    val finished = CountDownLatch(1)
    val failure = AtomicReference<Throwable?>()
    val transformer = AtomicReference<Transformer?>()
    try {
      handler.post {
        try {
          transformer.set(build(thread, headers, options, screenFps, probe, finished, failure))
          val effect = SmoothEffect(options, screenFps, SmoothGate().apply { active = true }, offline = true, knownRate = probe?.rate)
          val item = EditedMediaItem.Builder(MediaItem.fromUri(uri)).setEffects(Effects(listOf(), listOf(effect))).build()
          transformer.get()!!.start(item, output.path)
        } catch (error: Throwable) {
          failure.set(error)
          finished.countDown()
        }
      }
      while (!finished.await(POLL_MS, TimeUnit.MILLISECONDS)) {
        val stop = if (cancelled()) ExportOutcome.STOPPED else blocker(conditions)
        if (stop != null) {
          val stopped = CountDownLatch(1)
          handler.post {
            runCatching { transformer.get()?.cancel() }
            stopped.countDown()
          }
          stopped.await(STOP_WAIT_MS, TimeUnit.MILLISECONDS)
          return stop
        }
        handler.post {
          val held = ProgressHolder()
          if (transformer.get()?.getProgress(held) == Transformer.PROGRESS_STATE_AVAILABLE) progress(held.progress / 100.0)
        }
      }
      failure.get()?.let { error ->
        throw error as? IOException ?: IOException(error.message ?: "The phone couldn't smooth this video into a copy.", error)
      }
      if (!output.isFile || output.length() == 0L) throw IOException("The smooth copy came out empty.")
      if (cancelled()) return ExportOutcome.STOPPED
      if (output.length() > copies.playedLimit()) return ExportOutcome.TOO_BIG
      if (copies.adoptPhone(key, output)) return ExportOutcome.KEPT
      return if (store.pinned(key)) ExportOutcome.PINNED else ExportOutcome.STOPPED
    } finally {
      thread.quitSafely()
      // Quit only once the transformer is let go: a stop waits for that above, and the end of a copy is its end.
      thread.join(STOP_WAIT_MS)
      folder.deleteRecursively()
    }
  }

  /** On the export's own thread, which the transformer stays on. */
  private fun build(
    thread: HandlerThread,
    headers: Map<String, String>,
    options: SmoothOptions,
    screenFps: Float,
    probe: Probe?,
    finished: CountDownLatch,
    failure: AtomicReference<Throwable?>,
  ): Transformer {
    // The PC's address signs in with the same headers as when the video plays.
    val http = DefaultHttpDataSource.Factory().setDefaultRequestProperties(headers)
    val sources = DefaultMediaSourceFactory(DefaultDataSource.Factory(context, http))
    val loader = DefaultAssetLoaderFactory(context, DefaultDecoderFactory.Builder(context).build(), Clock.DEFAULT, sources, DataSourceBitmapLoader.Builder(context).build())
    val builder = Transformer.Builder(context)
      .setLooper(thread.looper)
      .setAssetLoaderFactory(loader)
      // Opening an engine can take seconds the first time, which isn't a stuck export.
      .setMaxDelayBetweenMuxerSamplesMs(MAX_SAMPLE_DELAY_MS)
      .addListener(object : Transformer.Listener {
        override fun onCompleted(composition: Composition, exportResult: ExportResult) {
          finished.countDown()
        }

        override fun onError(composition: Composition, exportResult: ExportResult, exportException: ExportException) {
          failure.set(exportException)
          finished.countDown()
        }
      })
    if (probe?.rate != null && probe.width > 0 && probe.height > 0) {
      val short = workShortSide(probe.width, probe.height, options.maxShort)
      val long = (short.toDouble() * maxOf(probe.width, probe.height) / minOf(probe.width, probe.height)).roundToInt()
      val settings = VideoEncoderSettings.Builder().setBitrate(exportBitrate(long, short, wantedFps(options, probe.rate, screenFps))).build()
      builder.setEncoderFactory(DefaultEncoderFactory.Builder(context).setRequestedVideoEncoderSettings(settings).build())
    }
    return builder.build()
  }

  /** The video's size, frame rate and whether it is HDR, from its container. */
  private fun probe(uri: String, headers: Map<String, String>): Probe? {
    val extractor = MediaExtractor()
    try {
      extractor.setDataSource(context, Uri.parse(uri), headers)
      for (track in 0 until extractor.trackCount) {
        val format = extractor.getTrackFormat(track)
        if (format.getString(MediaFormat.KEY_MIME)?.startsWith("video/") != true) continue
        val fps = frameRate(format)
        val transfer = if (format.containsKey(MediaFormat.KEY_COLOR_TRANSFER)) format.getInteger(MediaFormat.KEY_COLOR_TRANSFER) else 0
        return Probe(
          width = if (format.containsKey(MediaFormat.KEY_WIDTH)) format.getInteger(MediaFormat.KEY_WIDTH) else 0,
          height = if (format.containsKey(MediaFormat.KEY_HEIGHT)) format.getInteger(MediaFormat.KEY_HEIGHT) else 0,
          // Only a common rate is taken on the file's word: a recording whose rate varies may say anything, and is then
          // measured from its frames as when it plays.
          rate = fps?.takeIf { it > 1 && it < 1000 }?.let(RateMeter::commonOrNull),
          hdr = transfer == MediaFormat.COLOR_TRANSFER_ST2084 || transfer == MediaFormat.COLOR_TRANSFER_HLG,
        )
      }
      return null
    } finally {
      extractor.release()
    }
  }

  /** Written as a whole or a fractional number, depending on the file. */
  private fun frameRate(format: MediaFormat): Double? {
    if (!format.containsKey(MediaFormat.KEY_FRAME_RATE)) return null
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) return format.getNumber(MediaFormat.KEY_FRAME_RATE)?.toDouble()
    return runCatching { format.getInteger(MediaFormat.KEY_FRAME_RATE).toDouble() }.getOrElse { runCatching { format.getFloat(MediaFormat.KEY_FRAME_RATE).toDouble() }.getOrNull() }
  }

  private fun screenFps(): Float {
    val manager = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
    return manager.getDisplay(Display.DEFAULT_DISPLAY)?.supportedModes?.maxOfOrNull { it.refreshRate } ?: 60f
  }

  /** Plugged in, whether or not the battery is filling right now: a phone that holds its charge at 80% still counts. */
  private fun pluggedIn(): Boolean? {
    val battery = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED)) ?: return null
    return battery.getIntExtra(BatteryManager.EXTRA_PLUGGED, 0) != 0
  }

  private fun metered(): Boolean? = context.getSystemService(ConnectivityManager::class.java)?.isActiveNetworkMetered

  private fun hot(): Boolean {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) return false
    val power = context.getSystemService(Context.POWER_SERVICE) as PowerManager
    return power.currentThermalStatus >= PowerManager.THERMAL_STATUS_SEVERE
  }

  private companion object {
    const val TAG = "GrabberxExport"
    /** Often enough that a player waiting to open an engine waits a moment at most. */
    const val POLL_MS = 200L
    const val STOP_WAIT_MS = 10_000L
    const val MAX_SAMPLE_DELAY_MS = 60_000L
  }
}
