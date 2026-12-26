package expo.modules.grabberxsmooth

import java.util.concurrent.Executors
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit

/**
 * Single-slot warm engine cache so swiping between videos of the same resolution and settings acquires an already
 * initialized LSFG (Vulkan) or open-svpflow engine in <1 ms instead of paying a 500-1200 ms cold startup every time.
 *
 * Parked engines are evicted automatically after [ttlMs] of inactivity, and immediately whenever an offline export
 * starts (`evictAll`), so a parked engine never contends with `PhoneExports` for the GPU or Vulkan pipeline file.
 */
internal class WarmSlot<K : Any, V : Any>(
  private val close: (V) -> Unit,
  private val ttlMs: Long = DEFAULT_TTL_MS,
  private val nowMs: () -> Long = System::currentTimeMillis,
  private val scheduleEvict: ((Long, () -> Unit) -> (() -> Unit))? = null,
) {
  private var entryKey: K? = null
  private var entryValue: V? = null
  private var storedAtMs: Long = 0L
  private var cancelTimer: (() -> Unit)? = null

  /** Takes the parked engine if its key matches and it hasn't expired. Returns null otherwise. */
  fun take(key: K): V? {
    val stale: V?
    val hit: V?
    synchronized(this) {
      val current = entryValue ?: return null
      if (nowMs() - storedAtMs >= ttlMs) {
        stale = current
        hit = null
        clearLocked()
      } else if (entryKey == key) {
        stale = null
        hit = current
        clearLocked()
      } else {
        stale = null
        hit = null
      }
    }
    stale?.let(close)
    return hit
  }

  /** Parks `value` under `key`, closing any previously parked engine. */
  fun park(key: K, value: V) {
    val replaced: V?
    synchronized(this) {
      replaced = entryValue
      clearLocked()
      entryKey = key
      entryValue = value
      storedAtMs = nowMs()
      cancelTimer = scheduleEvict?.invoke(ttlMs) { evictIfExpired() }
    }
    replaced?.let(close)
  }

  /** Evicts and closes whatever is currently parked, if anything. */
  fun evict() {
    val old: V?
    synchronized(this) {
      old = entryValue
      clearLocked()
    }
    old?.let(close)
  }

  private fun evictIfExpired() {
    val stale: V?
    synchronized(this) {
      val current = entryValue ?: return
      if (nowMs() - storedAtMs < ttlMs) return
      stale = current
      clearLocked()
    }
    stale?.let(close)
  }

  private fun clearLocked() {
    cancelTimer?.invoke()
    cancelTimer = null
    entryKey = null
    entryValue = null
    storedAtMs = 0L
  }

  companion object {
    const val DEFAULT_TTL_MS = 30_000L
  }
}

internal data class LsfgCacheKey(
  val width: Int,
  val height: Int,
  val version: String,
  val flowScale: Float,
  val performance: Boolean,
  val places: Int,
  val shaders: String,
)

internal data class SvpCacheKey(
  val width: Int,
  val height: Int,
  val sourceNum: Long,
  val sourceDen: Long,
  val superOpt: String,
  val analyseOpt: String,
  val smoothOpt: String,
  val halfSearch: Boolean,
  val tier: Int,
)

/** Shared warm engine caches for screen players. Always evicted before `PhoneExports` runs. */
internal object EngineCache {
  private val reaper = Executors.newSingleThreadScheduledExecutor { r ->
    Thread(r, "grabberx-engine-reaper").apply { isDaemon = true }
  }

  private fun schedule(delayMs: Long, action: () -> Unit): () -> Unit {
    val future: ScheduledFuture<*> = reaper.schedule(action, delayMs, TimeUnit.MILLISECONDS)
    return { future.cancel(false) }
  }

  val lsfg = WarmSlot<LsfgCacheKey, Long>(
    close = { handle -> reaper.execute { LsfgNative.close(handle) } },
    scheduleEvict = ::schedule,
  )

  val svp = WarmSlot<SvpCacheKey, Engine>(
    close = { engine -> reaper.execute { engine.close() } },
    scheduleEvict = ::schedule,
  )

  /** Evicts all parked screen engines immediately (e.g. before offline export starts). */
  fun evictAll() {
    lsfg.evict()
    svp.evict()
  }
}
