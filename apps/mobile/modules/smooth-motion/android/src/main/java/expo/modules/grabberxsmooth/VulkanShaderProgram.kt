package expo.modules.grabberxsmooth

import android.util.Log
import androidx.media3.common.C
import androidx.media3.common.GlTextureInfo
import androidx.media3.common.util.GlUtil
import androidx.media3.common.util.UnstableApi
import java.io.File
import java.util.concurrent.TimeUnit
import java.util.concurrent.TimeoutException
import java.util.concurrent.locks.LockSupport
import kotlin.math.ceil
import kotlin.math.roundToLong

/**
 * A frame generator on Vulkan, LSFG or RIFE. It takes source frames and leaves the frames it makes in pictures it shares with
 * OpenGL, so none passes through the processor. `create` and `close` run anywhere, the rest on the GL thread.
 */
internal interface FrameMaker {
  /** Its name in the log and in what a file that failed says. */
  val name: String
  /**
   * How many source frames a made frame may take to be drawn, 1 or 2. With 1 a card that is busy for most of the time between
   * two source frames is late at the smallest hitch.
   */
  val hold: Int get() = 1
  /** The file with what the card's driver made of its programs. */
  val programs: String

  /** Opens it for one size. `places` is how many frames can be made and not yet given back. */
  fun create(width: Int, height: Int, places: Int): Long
  /** The textures of the shared pictures: [INPUTS] for source frames, then those of the frames made. */
  fun attach(handle: Long): IntArray
  /** Waits until the card has read input `slot`, so it may be drawn into again; false when it is too far behind for that. */
  fun claim(handle: Long, slot: Int): Boolean
  /** Takes in the frame drawn into input `slot`; `prime` starts afresh from it. Returns the frame's number. */
  fun push(handle: Long, slot: Int, prime: Boolean): Long
  /** Starts the frame `t` of the way between the last two; returns its output, or -1 when none is free. */
  fun draw(handle: Long, t: Float): Int
  fun ready(handle: Long, slot: Int): Boolean
  fun give(handle: Long, slot: Int)
  /** Whether frame `number` starts another shot than the one before it. */
  fun cut(handle: Long, number: Long): Boolean
  fun detach(handle: Long)
  fun close(handle: Long)

  companion object {
    /** The same in both native libraries. */
    const val INPUTS = 5
  }
}

/** An opened generator for one picture size, and the textures it shares with OpenGL. */
private class Opened(private val maker: FrameMaker, val handle: Long, val width: Int, val height: Int) {
  private var fbos = listOf<GlTextureInfo>()
  private var made = IntArray(0)
  private var turn = 0

  /** On the GL thread, once. Cleans up partial FBOs if GL fails mid-loop. */
  fun attach() {
    val textures = maker.attach(handle)
    val built = ArrayList<GlTextureInfo>(FrameMaker.INPUTS)
    try {
      for (slot in 0 until FrameMaker.INPUTS) {
        built.add(GlTextureInfo(textures[slot], GlUtil.createFboForTexture(textures[slot]), C.INDEX_UNSET, width, height))
      }
    } catch (e: Exception) {
      for (input in built) runCatching { GlUtil.deleteFbo(input.fboId) }
      throw e
    }
    fbos = built
    made = textures.copyOfRange(FrameMaker.INPUTS, textures.size)
  }

  /** The input to draw the next source frame into, once the card is done with what it held; null when it is too far behind. */
  fun nextInput(): Pair<Int, GlTextureInfo>? {
    val slot = turn % FrameMaker.INPUTS
    if (!maker.claim(handle, slot)) return null
    turn++
    return slot to fbos[slot]
  }

  fun output(slot: Int) = GlTextureInfo(made[slot], C.INDEX_UNSET, C.INDEX_UNSET, width, height)

  /** On the GL thread; closing the engine afterwards may run anywhere. */
  fun detach() {
    for (input in fbos) GlUtil.deleteFbo(input.fboId)
    fbos = emptyList()
    maker.detach(handle)
  }
}

/** A frame on its way out. Without a `slot` it is source frame `source` itself; with one, it lies `t` of the way there. */
internal class MadeTick(source: Long, timeUs: Long, val slot: Int = -1, val number: Long = 0, val t: Float = 1f) : Tick(source, timeUs)

/**
 * Smooth motion with LSFG, the frame generator in the user's own Lossless Scaling, or with RIFE. Every frame stays on the
 * graphics card: it is drawn into a buffer Vulkan reads, and the frames Vulkan makes are drawn from buffers it wrote. Frames go
 * out on a steady clock, a source frame or two behind, so the card has that long to draw them; one not drawn in time is left
 * out rather than waited for.
 */
@UnstableApi
internal class VulkanShaderProgram(
  options: SmoothOptions,
  screenFps: Float,
  hdr: Boolean,
  gate: SmoothGate,
  private val maker: FrameMaker,
  offline: Boolean = false,
  knownRate: Rate? = null,
  recorder: LiveRecorder? = null,
) : SmoothingProgram<MadeTick, Long>(options, screenFps, hdr, gate, offline, knownRate, recorder) {
  override val tag = "Grabberx${maker.name}"
  override val alignWidth = 2
  override val alignHeight = 2
  override val threads = 1
  override val heldSources get() = hold
  override val overflow = KEPT

  private var engine: Opened? = null
  /** Whether we already gave a warm pipeline-cache open one brief frame-0 hold for this video size. */
  private var waitedOpen = false
  /** How many source frames one smoothed frame advances, at the rate measured last. */
  private var step = 1.0
  private val clock = FrameClock()
  /** Slow motion makes so many frames of a source frame that there is no memory for two of them. */
  private val hold get() = if ((maker.hold + 1) * ceil(1 / step).toInt() + 2 <= MOST_PLACES) maker.hold else 1

  override fun process(input: GlTextureInfo, timeUs: Long): Boolean {
    val current = readyEngine() ?: return false
    try {
      return feed(current, input, timeUs)
    } catch (e: IllegalStateException) {
      fail("${maker.name} couldn't take a frame", e)
      return false
    }
  }

  override fun sourceTick(index: Long, timeUs: Long) = MadeTick(index, timeUs)

  /** A source frame goes out once the next has arrived, by when the frames before it have been drawn. */
  override fun neededSource(tick: MadeTick) = if (engine == null) null else tick.source + hold

  override fun hasEngine() = engine != null

  override fun targetFpsNow(): Double = meter.rate()?.let(::outputFps) ?: 0.0

  override fun closeEngine() {
    engine?.let(::retire)
    engine = null
  }

  override fun resized() {
    waitedOpen = false
  }

  override fun closeOpened(value: Long) = maker.close(value)

  override fun keptLimit() = KEPT

  /** The card finishes a frame given back with nobody waiting. */
  override fun discard(tick: MadeTick) {
    val current = engine ?: return
    if (tick.slot >= 0) maker.give(current.handle, tick.slot)
  }

  private fun outputFps(source: Rate): Double = minOf(wantedFps(source), source.fps * MAX_PER_SOURCE)

  /**
   * Places for frames made and not yet shown. Those of one source frame still wait while the next one's are drawn, so
   * twice as many as are made of a source frame, or three times with a longer [hold], about 8 MB each at 1080p.
   */
  private fun places(): Int = ((hold + 1) * ceil(1 / step).toInt() + 2).coerceIn(MIN_PLACES, MOST_PLACES)

  private fun startOpening(): Opening<Long> {
    val (w, h) = workWidth to workHeight
    val places = places()
    return open { maker.create(w, h, places) }
  }

  /** The engine for this video, or null while frames go through as they are. */
  private fun readyEngine(): Opened? {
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
    val out = outputFps(rate)
    step = rate.fps / out
    engine?.let { return it }
    // Opening compiles the shaders, which takes seconds the first time, so it happens beside the video.
    val pending = opening ?: startOpening().also { opening = it }
    // When the pipeline cache is already warm on disk, hold frame 0 briefly so the first second doesn't play unsmoothed.
    if (!pending.future.isDone && !offline) {
      if (waitedOpen || !File(maker.programs).exists()) return null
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
      if (offline) abort("${maker.name} didn't start") else trouble(SmoothTrouble.FAILED)
      return null
    }
    val opened = attached(Opened(maker, handle, workWidth, workHeight)) ?: return null
    engine = opened
    restart(resetTimestamps = false)
    return opened
  }

  /** Null, and no more tries, on a phone whose OpenGL can't share its frames with Vulkan. */
  private fun attached(made: Opened): Opened? = try {
    made.attach()
    made
  } catch (e: IllegalStateException) {
    retire(made)
    fail("${maker.name} couldn't share frames with OpenGL", e)
    null
  } catch (e: GlUtil.GlException) {
    retire(made)
    fail("${maker.name} couldn't share frames with OpenGL", e)
    null
  }

  private fun result(pending: Opening<Long>): Long? = try {
    pending.future.get()
  } catch (e: Exception) {
    Log.w(tag, "${maker.name} didn't start", e)
    null
  }

  /** False when the card is too far behind to take the frame, which then goes through as it is. */
  private fun feed(engine: Opened, input: GlTextureInfo, timeUs: Long): Boolean {
    val previous = kept.lastOrNull()
    var free = engine.nextInput()
    val until = System.nanoTime() + OFFLINE_WAIT_NS
    while (free == null && offline && System.nanoTime() < until) free = engine.nextInput()
    if (free == null) {
      if (offline) abort("${maker.name} took too long over a frame") else {
        // Smoothing starts afresh with the next one.
        starting = true
        miss()
      }
      return false
    }
    val (slot, target) = free
    val frame = keep(input, timeUs, queue = false)
    draw(frame.texture, target)
    val number = maker.push(engine.handle, slot, starting)

    // The first frame after a start or a seek shows at once; after a change of engine it queues behind the others.
    if (starting || previous == null || previous.index != frame.index - 1) {
      starting = false
      clock.start(frame.index, step)
      if (ticks.isEmpty()) emitCopy(frame.texture, timeUs) else ticks.addLast(MadeTick(frame.index, timeUs, number = number))
      return true
    }
    clock.follow(previous.index, step)
    clock.upTo(frame.index) { _, position ->
      val t = (position - previous.index).toFloat()
      if (t >= 1 - SNAP) {
        ticks.addLast(MadeTick(frame.index, timeUs, number = number))
      } else if (t <= SNAP) {
        ticks.addLast(MadeTick(previous.index, previous.timeUs, number = number))
      } else {
        val made = maker.draw(engine.handle, t)
        val time = previous.timeUs + ((timeUs - previous.timeUs) * t.toDouble()).roundToLong()
        if (made >= 0) {
          ticks.addLast(MadeTick(frame.index, time, made, number, t))
        } else if (offline) {
          // Never when a file is made, which takes no more source frames until the frames made are out.
          abort("${maker.name} had nowhere to draw a frame")
          return true
        } else {
          miss()
        }
      }
    }
    return true
  }

  override fun emit(tick: MadeTick) {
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
    if (waitNs > 0L && !maker.ready(current.handle, tick.slot)) {
      awaitReady(current, tick.slot, waitNs)
    }
    if (!maker.ready(current.handle, tick.slot)) {
      if (offline) {
        maker.give(current.handle, tick.slot)
        abort("${maker.name} took too long to draw a frame")
        return
      }
      miss()
      maker.give(current.handle, tick.slot)
      standIn(tick.source - 1, tick.timeUs)
      return
    }
    if (tick.timeUs > lastEmittedUs) {
      if (maker.cut(current.handle, tick.number)) {
        // Nothing is drawn across a cut: the nearer of the two shots stands in.
        source(if (tick.t < 0.5f) tick.source - 1 else tick.source)?.let { emitCopy(it, tick.timeUs) }
      } else {
        emitCopy(current.output(tick.slot), tick.timeUs)
      }
    }
    maker.give(current.handle, tick.slot)
  }

  /** Waits up to `maxWaitNs` for Vulkan to finish drawing `slot`, polling at sub-millisecond granularity. */
  private fun awaitReady(engine: Opened, slot: Int, maxWaitNs: Long) {
    val until = System.nanoTime() + maxWaitNs
    while (!maker.ready(engine.handle, slot) && System.nanoTime() < until) {
      if (Thread.currentThread().isInterrupted) break
      LockSupport.parkNanos(500_000L)
    }
  }

  private fun retire(old: Opened) {
    old.detach()
    // Closing waits for the card to finish, which the video shouldn't.
    workers().execute { maker.close(old.handle) }
  }

  private companion object {
    const val KEPT = 6
    const val MIN_PLACES = 8
    /** The most frames made of one source frame, which only slow motion reaches. */
    const val MAX_PER_SOURCE = 20
    const val MOST_PLACES = 2 * MAX_PER_SOURCE + 2
    const val SNAP = 1e-3f
    /** Brief frame-0 wait when the shader pipeline cache is already warm on disk. */
    const val WARM_OPEN_WAIT_MS = 220L
    /** Source frames after start/seek/loop given a bounded GPU wait so the decode burst fills outputs with smooth frames. */
    const val BURST_FRAMES = 8
    const val BURST_WAIT_NS = 25_000_000L
    /** Steady-state grace when >=2 smoothed frames are already buffered downstream. */
    const val STEADY_WAIT_NS = 6_000_000L
  }
}
