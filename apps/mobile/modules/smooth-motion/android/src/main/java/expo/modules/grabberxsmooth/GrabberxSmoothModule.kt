package expo.modules.grabberxsmooth

import android.content.Context
import android.hardware.display.DisplayManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.Display
import androidx.annotation.OptIn
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.VideoSize
import androidx.media3.common.util.UnstableApi
import expo.modules.kotlin.exception.Exceptions
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import expo.modules.kotlin.records.Field
import expo.modules.kotlin.records.Record
import expo.modules.video.player.VideoPlayer
import java.io.File
import java.io.IOException
import java.util.WeakHashMap
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

internal class SmoothGate {
  @Volatile var active = false
  /** Container frame rate detected from ExoPlayer's video format so smoothing starts on frame 0 instead of waiting 6 frames. */
  @Volatile var knownRate: Rate? = null
  /** Live-capture request for the currently active video (zero-extra-GPU hardware-encoded tee). */
  @Volatile var captureSpec: LiveCaptureSpec? = null
}

class SmoothOptions : Record {
  @Field var superOpt: String = "{}"
  @Field var analyseOpt: String = "{}"
  @Field var smoothOpt: String = "{}"
  @Field var halfSearch: Boolean = false
  /** The shorter side a video is scaled down to before smoothing; 0 keeps its own size. */
  @Field var maxShort: Int = 1080
  /** Frames a second to reach; 0 doubles the video's own. */
  @Field var target: Int = 60
  /** Playback speed the rate in `smoothOpt` was chosen for; 1 when speed matching is off. */
  @Field var speed: Double = 1.0
  /** The most frames a second of video to make, which only slow motion reaches. */
  @Field var maxFps: Double = 480.0
  /** "svpflow", "lsfg" or "rife4". The last two use their own fields below, `maxShort`, `target`, `speed` and `maxFps`. */
  @Field var engine: String = "svpflow"
  /** The file of the user's LSFG shaders, as the PC translated them or this phone did (`LsfgImports`). */
  @Field var lsfgShaders: String = ""
  /** The version of LSFG those are: "3.1", or "4", which has no `lsfgPerformance`. */
  @Field var lsfgVersion: String = "3.1"
  @Field var lsfgFlowScale: Double = 0.75
  @Field var lsfgPerformance: Boolean = true
  /** The shorter side of the largest picture RIFE looks for motion in; 0 for the phone's own. */
  @Field var rifeDetail: Int = 0
}

class GrabberxSmoothModule : Module() {
  private val gates = WeakHashMap<VideoPlayer, SmoothGate>()

  private val context: Context
    get() = appContext.reactContext?.applicationContext ?: throw Exceptions.ReactContextLost()

  override fun definition() = ModuleDefinition {
    Name("GrabberxSmooth")

    Function("screenFps") { screenFps() }

    /** Whether RIFE's library came with this build: there is one for 64-bit ARM only. */
    Function("hasRife") { -> RifeNative.present }

    /** Why the video on screen plays as it is although smoothing is on: `engine` and `why`, both null when nothing is wrong. */
    Function("trouble") { -> asMap(SmoothTrouble.now) }

    OnCreate { SmoothTrouble.listener = { sendEvent("onTrouble", asMap(it)) } }

    OnDestroy { SmoothTrouble.listener = null }

    Function("attach") { player: VideoPlayer, options: SmoothOptions ->
      attach(player, options)
    }

    Function("setActive") { player: VideoPlayer, active: Boolean ->
      setActive(player, active)
    }

    Function("setLiveCapture") { player: VideoPlayer, _key: String, _sourceUri: String, _headers: Map<String, String>, _persist: Boolean ->
      // Live EGL surface tee is disabled: switching EGL surfaces inside Media3's GL thread crashes on some GPUs.
      gateFor(player).captureSpec = null
    }

    Function("clearLiveCapture") { player: VideoPlayer ->
      gateFor(player).captureSpec = null
    }

    /** The address the player reads one of the PC's saved copies at, kept on the phone as it plays (`CopyProvider`). */
    Function("copyUri") { url: String, headers: Map<String, String>, key: String ->
      if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) null else Copies.of(context).uriOf(CopyOrigin(url, headers, key))
    }

    /** The most bytes of the PC's copies kept on the phone. */
    Function("copyLimit") { -> Copies.of(context).limit().toDouble() }

    // On threads for disk and network work, so a slow PC never holds up the other modules' calls.
    AsyncFunction("setCopyLimit") Coroutine { bytes: Double -> onDisk { Copies.of(context).setLimit(bytes.toLong()) } }

    AsyncFunction("copyBytes") Coroutine { -> onDisk { Copies.of(context).store.bytes().toDouble() } }

    AsyncFunction("pinnedCopyBytes") Coroutine { -> onDisk { Copies.of(context).store.pinnedSize().toDouble() } }

    AsyncFunction("clearCopies") Coroutine { ->
      EngineCache.evictAll()
      LiveRecorder.clearLoopCache(context)
      onDisk { Copies.of(context).clear() }
    }

    AsyncFunction("emptyCopies") Coroutine { ->
      LiveRecorder.clearLoopCache(context)
      onDisk { Copies.of(context).empty() }
    }

    /** The start of a copy that may be opened next, fetched now. Failing is fine: it is fetched when it is opened. */
    AsyncFunction("warmCopy") Coroutine { url: String, headers: Map<String, String>, key: String ->
      onDisk { runCatching { Copies.of(context).warm(CopyOrigin(url, headers, key)) }.isSuccess }
    }

    Events("onCopyProgress", "onExportProgress", "onLiveCaptured", "onTrouble")

    /** Fetches the whole of a copy and holds on to it, so it plays without the PC. False when it was cancelled. */
    AsyncFunction("cacheCopy") Coroutine { url: String, headers: Map<String, String>, key: String ->
      onDisk {
        Copies.of(context).cache(CopyOrigin(url, headers, key)) { done, size ->
          sendEvent("onCopyProgress", mapOf("key" to key, "done" to done.toDouble(), "size" to size.toDouble()))
        }
      }
    }

    Function("cancelCacheCopy") { key: String -> Copies.of(context).cancelCache(key) }

    /** How much of a copy is here, how big it is (0 when that isn't known) and whether it is held whole. */
    AsyncFunction("copyStatus") Coroutine { key: String ->
      onDisk {
        val copies = Copies.of(context)
        mapOf(
          "bytes" to copies.store.bytesOf(key).toDouble(),
          "size" to (copies.store.identityOf(key)?.size ?: 0L).toDouble(),
          "cached" to (copies.cachedIdentity(key) != null),
        )
      }
    }

    /** The most bytes the copies kept because they were played may take, apart from `copyLimit`. */
    Function("playedCopyLimit") { -> Copies.of(context).playedLimit().toDouble() }

    AsyncFunction("setPlayedCopyLimit") Coroutine { bytes: Double -> onDisk { Copies.of(context).setPlayedLimit(bytes.toLong()) } }

    AsyncFunction("playedCopyBytes") Coroutine { -> onDisk { Copies.of(context).store.playedSize().toDouble() } }

    /** Fetches the rest of a copy that was played and keeps it whole under the played copies' limit. Quiet: no progress. */
    AsyncFunction("keepPlayedCopy") Coroutine { url: String, headers: Map<String, String>, key: String, unmeteredOnly: Boolean ->
      onDisk { Copies.of(context).keepPlayed(CopyOrigin(url, headers, key), unmeteredOnly) }
    }

    Function("stopKeepingPlayed") { -> Copies.of(context).stopKeepingPlayed() }

    AsyncFunction("playedCopyKeys") Coroutine { -> onDisk { Copies.of(context).playedKeys() } }

    AsyncFunction("emptyPlayedCopies") Coroutine { ->
      LiveRecorder.clearLoopCache(context)
      onDisk { Copies.of(context).emptyPlayed() }
    }

    AsyncFunction("cachedCopyKeys") Coroutine { -> onDisk { Copies.of(context).cachedKeys() } }

    AsyncFunction("dropCopy") Coroutine { key: String -> onDisk { Copies.of(context).drop(key) } }

    /**
     * Smooths a video on this phone into a file and keeps it among the played smooth copies as `key`. Answers what became
     * of it (`ExportOutcome.word`); rejects when it failed. One at a time: another asked meanwhile answers "busy".
     */
    AsyncFunction("exportSmoothed") Coroutine { uri: String, headers: Map<String, String>, key: String, options: SmoothOptions, chargingOnly: Boolean, unmeteredOnly: Boolean ->
      onDisk {
        Copies.of(context).exports.export(uri, headers, key, options, chargingOnly, unmeteredOnly) { share ->
          sendEvent("onExportProgress", mapOf("key" to key, "share" to share))
        }.word
      }
    }

    Function("cancelExport") { -> Copies.of(context).exports.cancel() }

    /**
     * Makes LSFG's shaders of the Lossless.dll at `uri`, a file the user chose. Answers with the files made as `paths`, or
     * with `error`, said so that it can be shown.
     */
    AsyncFunction("importLsfg") Coroutine { uri: String ->
      onDisk {
        try {
          mapOf("paths" to LsfgImports.import(context, uri))
        } catch (e: IllegalStateException) {
          mapOf("error" to e.message)
        } catch (e: IOException) {
          mapOf("error" to (e.message ?: "The file couldn't be read."))
        } catch (_: SecurityException) {
          mapOf("error" to "This app isn't allowed to read that file.")
        }
      }
    }

    /** The files of shaders made so. The first call looks whether each is whole. */
    Function("importedLsfg") { -> LsfgImports.of(context).paths() }

    AsyncFunction("importedLsfgBytes") Coroutine { -> onDisk { LsfgImports.of(context).bytes().toDouble() } }

    AsyncFunction("removeImportedLsfg") Coroutine { -> onDisk { LsfgImports.of(context).remove() } }

    /** Writes a copy held whole to `uri` as one video file. False when it isn't here. */
    AsyncFunction("exportCopy") Coroutine { key: String, uri: String ->
      onDisk { Copies.of(context).export(key, File(Uri.parse(uri).path!!)) }
    }
  }

  private fun asMap(trouble: SmoothTrouble.Trouble?) = mapOf("engine" to trouble?.engine, "why" to trouble?.why)

  private suspend fun <T> onDisk(work: () -> T): T = withContext(Dispatchers.IO) { work() }

  private fun screenFps(): Float {
    val manager = context.getSystemService(Context.DISPLAY_SERVICE) as DisplayManager
    return manager.getDisplay(Display.DEFAULT_DISPLAY)?.supportedModes?.maxOfOrNull { it.refreshRate } ?: 60f
  }

  private fun gateFor(player: VideoPlayer): SmoothGate = synchronized(gates) {
    gates.getOrPut(player) { SmoothGate() }
  }

  /** Effects only reach a player that hasn't shown video yet, so this is called as it is made. */
  @OptIn(UnstableApi::class)
  private fun attach(player: VideoPlayer, options: SmoothOptions) {
    val gate = gateFor(player)
    val effect = SmoothEffect(options, screenFps(), gate)
    // After the player's own first `prepare`, which was posted to the same thread when it was made.
    Handler(Looper.getMainLooper()).post {
      runCatching {
        val exo = player.player
        fun syncFormatRate() {
          val fps = exo.videoFormat?.frameRate?.toDouble()
          gate.knownRate = if (fps != null && fps in 10.0..120.0) RateMeter.of(fps) else null
        }
        syncFormatRate()
        exo.addListener(object : Player.Listener {
          override fun onTracksChanged(tracks: Tracks) = syncFormatRate()
          override fun onVideoSizeChanged(videoSize: VideoSize) = syncFormatRate()
        })
        exo.setVideoEffects(listOf(effect))
      }
    }
  }

  private fun setActive(player: VideoPlayer, active: Boolean) {
    gateFor(player).active = active
  }
}
