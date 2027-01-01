package expo.modules.grabberxsmooth

import android.content.Context
import android.os.Build
import android.os.PowerManager
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * How hot the phone is. `status` counts as Android's own does, from 0 (cool) to 6 (shutting down). `forecast` is how
 * near it will soon be to being slowed down, where 1 is a status of 3 (severe). Each is null when the phone doesn't say.
 */
internal data class Heat(val status: Int?, val forecast: Float? = null) {
  /** The status, or what is about to be one: it is better to do less now than to be slowed down in a moment. */
  val level: Int get() = maxOf(status ?: 0, if (forecast != null && forecast >= 1f) MODERATE else 0)

  /** Whether the phone can take on more work. */
  val cool: Boolean get() = level <= LIGHT && (forecast == null || forecast < WARM)

  companion object {
    const val LIGHT = 1
    const val MODERATE = 2
    const val SEVERE = 3
    const val CRITICAL = 4
    /** From here on it is too near to being slowed down for more work. */
    const val WARM = 0.85f

    val UNKNOWN = Heat(null)

    /** What Android answered. It says NaN for a forecast it doesn't have, and -1 for a status it couldn't get. */
    fun of(status: Int?, forecast: Float?) = Heat(status?.takeIf { it in 0..6 }, forecast?.takeIf { it.isFinite() && it >= 0 })
  }
}

/** Asks Android how hot the phone is, at most once a second for all players and beside their threads. */
internal object HeatReader {
  private val asker = Executors.newSingleThreadExecutor { work -> Thread(work, "grabberx-heat").apply { isDaemon = true } }
  private val asking = AtomicBoolean(false)
  @Volatile private var last = Heat.UNKNOWN
  @Volatile private var askedAt: Long? = null

  /** The last answer, while a newer one is asked for if it is old. */
  fun read(context: Context): Heat {
    val old = askedAt?.let { System.nanoTime() - it >= EVERY_NS } ?: true
    if (old && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q && asking.compareAndSet(false, true)) {
      askedAt = System.nanoTime()
      asker.execute {
        try {
          last = ask(context)
        } finally {
          asking.set(false)
        }
      }
    }
    return last
  }

  /** Some phones throw, or have no such service behind it. The time frames take is then all there is to go by. */
  private fun ask(context: Context): Heat {
    val power = context.getSystemService(PowerManager::class.java) ?: return Heat.UNKNOWN
    val status = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) runCatching { power.currentThermalStatus }.getOrNull() else null
    val forecast = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) runCatching { power.getThermalHeadroom(AHEAD_S) }.getOrNull() else null
    return Heat.of(status, forecast)
  }

  /** Android answers a forecast no more often than this. */
  private const val EVERY_NS = 1_000_000_000L
  private const val AHEAD_S = 10
}

/** What a program should do about the tier it runs. */
internal enum class Move { LIGHTER, HEAVIER, STOP }

/** The most of the time a card may be expected to need for smoothing when it begins. The app's own screens need the rest. */
internal const val MOST_SHARE = 0.75

/** The same for the lightest tier, which has none below it: less room for the rest, but better than no smoothing at all. */
internal const val LAST_SHARE = 0.9

/**
 * The heaviest of the tiers that a card can begin with, when the lightest of them takes `share` of the time there is. Null
 * when even that one is too much. `costs` are the tiers' beside each other, the heaviest first.
 */
internal fun startTier(costs: List<Double>, share: Double): Int? =
  costs.indices.firstOrNull { share * costs[it] / costs.last() <= MOST_SHARE } ?: costs.lastIndex.takeIf { share <= LAST_SHARE }

/**
 * Picks how much a smoothing program does, by the phone's heat and by how much of the time there is the frames take, so
 * it does less before frames come late, and more again once there is room. Down goes fast and up slowly, and a step up
 * that didn't last makes the next one wait longer. [Pacing] still steps in when frames do come late.
 *
 * `costs` are what the tiers cost beside each other, the heaviest first. Apart from Android so it can be tested, and only
 * for playing: a file is made at the settings asked for. `now` is a clock in nanoseconds.
 */
internal class ThermalGovernor(private val costs: List<Double>, private val now: () -> Long = System::nanoTime) {
  var tier = 0
    private set
  /** Too hot for any smoothing. */
  var stopped = false
    private set
  private val lightest = costs.lastIndex
  private var heat = Heat.UNKNOWN
  private var lastHeatStep: Long? = null

  /** The share of the time there is that frames take at this tier, averaged. */
  private var load: Double? = null
  private var samples = 0
  private var over = 0
  /** The lowest settled average seen at each tier. */
  private val best = arrayOfNulls<Double>(costs.size)
  /** Until when a tier isn't gone back to, because frames came late there. */
  private val slowUntil = LongArray(costs.size) { Long.MIN_VALUE }
  private var slowFor = FIRST_SLOW_NS

  private var movedAt = now()
  private var roomSince: Long? = null
  private var cooledAt: Long? = null
  private var roseAt: Long? = null
  private var hold = HOLD_NS

  /** Hot enough to stop smoothing. */
  val critical: Boolean get() = heat.level >= Heat.CRITICAL

  fun feel(heat: Heat) {
    this.heat = heat
  }

  /** The lightest tier the heat alone may ask for. */
  private fun floor(): Int = when {
    heat.level >= Heat.SEVERE -> lightest
    heat.level >= Heat.MODERATE -> (lightest + 1) / 2
    else -> 0
  }

  /** The tier to open an engine at, where `learned` is the one this video needed before. */
  fun first(learned: Int): Int = maxOf(learned, floor(), if (cooledAt != null) lightest else 0)

  /** An engine was put in place at `tier`. */
  fun opened(tier: Int) {
    this.tier = tier
    cooledAt = null
    settle()
  }

  /** After a seek or a loop frames come at another pace for a moment, so measuring starts again. */
  fun jumped() {
    load = null
    samples = 0
    over = 0
  }

  /** There is another way of working now, or none to change to: everything about the one before is over. */
  fun settle() {
    jumped()
    roomSince = null
    movedAt = now()
  }

  /** A source frame and those made after it took `share` of the time until the next one, at `tier`. */
  fun sample(tier: Int, share: Double) {
    if (tier != this.tier || !share.isFinite() || share < 0) return
    samples++
    // The plain mean of the first few, so that a slow frame among them counts no more than another.
    val average = load?.let { it + maxOf(ALPHA, 1.0 / samples) * (share - it) } ?: share
    load = average
    over = if (samples >= SETTLED_SAMPLES && average > FULL) over + 1 else 0
    if (samples >= BASELINE_SAMPLES) best[tier] = minOf(best[tier] ?: average, average)
  }

  /**
   * What to do now, asked once a source frame; `thinned` when only some of the frames wanted are made. The program does
   * it, or as near as it can, and then says so with [moved].
   */
  fun next(thinned: Boolean = false): Move? {
    if (critical) {
      if (stopped) {
        cooledAt = null
        roomSince = null
        return null
      }
      stopped = true
      roomSince = null
      return Move.STOP
    }
    if (stopped) {
      if (held(heat.cool)) {
        stopped = false
        cooledAt = now()
        roomSince = null
      }
      return null
    }
    if (tier < lightest) {
      val hot = tier < floor() && (lastHeatStep?.let { now() - it >= HEAT_STEP_NS } ?: true)
      if (hot) lastHeatStep = now()
      if (hot || over >= OVER_SAMPLES || drifts()) return Move.LIGHTER
    }
    val room = heat.cool && (thinned || (tier > 0 && tier - 1 >= floor() && now() >= slowUntil[tier - 1]))
    val growth = if (thinned) 2.0 else if (tier > 0) costs[tier - 1] / costs[tier] else 1.0
    val average = load.takeIf { samples >= SETTLED_SAMPLES }
    // Not measured again yet after a loop of a short video: that is no break in the room there was.
    if ((average != null || !room) && held(room && average!! * growth <= HEADROOM)) return Move.HEAVIER
    // A card with little to do slows itself down and looks busy, so now and then the next tier is simply tried.
    if (room && over == 0 && now() - movedAt >= maxOf(TRIAL_NS, hold)) return Move.HEAVIER
    return null
  }

  /** Whether `room` has been true for as long as it must be, without a break. */
  private fun held(room: Boolean): Boolean {
    if (!room) {
      roomSince = null
      return false
    }
    val since = roomSince ?: now().also { roomSince = it }
    return now() - since >= hold
  }

  /** A phone that doesn't say how hot it is shows it by taking longer over the same work. */
  private fun drifts(): Boolean {
    if (heat != Heat.UNKNOWN) return false
    val average = load ?: return false
    val before = best[tier] ?: return false
    return average > before * DRIFT && average > PRESSED
  }

  /**
   * The program went on at `to`, or at the same tier with fewer or more of the frames wanted, `lighter` telling which.
   * `late` when it did so because frames came late.
   */
  fun moved(to: Int, lighter: Boolean = to > tier, late: Boolean = false) {
    val time = now()
    if (lighter) {
      val failed = roseAt?.let { time - it < 2 * HOLD_NS } ?: false
      hold = if (failed) minOf(hold * 2, MAX_HOLD_NS) else HOLD_NS
      roseAt = null
      // Heat passes sooner than a tier that is too much for this card.
      if (late && heat.cool && to > tier) {
        for (heavier in 0 until to) slowUntil[heavier] = time + slowFor
        slowFor = minOf(slowFor * 2, MAX_SLOW_NS)
      }
    } else {
      roseAt = time
    }
    tier = to
    settle()
  }

  private companion object {
    const val ALPHA = 0.125
    const val SETTLED_SAMPLES = 8
    /** Averages in a row that leave no time over before it steps down. */
    const val OVER_SAMPLES = 3
    const val FULL = 0.95
    /** The most of the time the next heavier tier may be expected to take. */
    const val HEADROOM = 0.85
    const val DRIFT = 1.25
    /** Taking longer matters only once this much of the time is used. */
    const val PRESSED = 0.8
    const val BASELINE_SAMPLES = 30
    const val HEAT_STEP_NS = 1_000_000_000L
    const val HOLD_NS = 5_000_000_000L
    const val MAX_HOLD_NS = 60_000_000_000L
    const val TRIAL_NS = 5 * 60 * 1_000_000_000L
    const val FIRST_SLOW_NS = 60_000_000_000L
    const val MAX_SLOW_NS = 5 * 60 * 1_000_000_000L
  }
}
