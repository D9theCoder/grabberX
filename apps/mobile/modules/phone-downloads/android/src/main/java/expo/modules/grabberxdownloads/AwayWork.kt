package expo.modules.grabberxdownloads

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.os.Handler
import android.os.Looper
import android.util.Log
import expo.modules.grabberxservices.Headless
import expo.modules.grabberxservices.RunWatch
import expo.modules.grabberxservices.ServicePrefs
import kotlin.concurrent.thread

/**
 * The PC's schedule, kept by the phone while the PC is away (ADR-62). Whether it is time, whether the PC does it itself
 * and which accounts are asked is the app's JavaScript (`src/state/away-schedule.ts`); this has Android start it, and
 * does what it put in line. Android lets no service start from the background, so all of it goes in the job itself, about
 * ten minutes at a time.
 */
object AwayWork {
  /** Begins the ids of downloads nobody asked for. Also in `src/core/away-schedule.ts`. */
  const val AUTO = "phone-auto-"
  /** Planning a job under the id of one that runs or is ending would stop it, so the next one always has the other. */
  private val JOBS = intArrayOf(0x67780012, 0x67780013)
  private const val GO_ON_MS = 15 * 60 * 1000L

  /** The job that runs now, whose loop does whatever is put in line. */
  @Volatile internal var running: Int? = null
    set(value) {
      if (value != null) last = value
      field = value
    }
  @Volatile private var last: Int? = null

  private fun prefs(context: Context) = context.getSharedPreferences("grabberx.away-work", Context.MODE_PRIVATE)

  internal fun dueAt(context: Context): Long = prefs(context).getLong("dueAt", 0)

  /** When to look next, or never with 0. */
  fun plan(context: Context, dueAt: Long, unmetered: Boolean) {
    prefs(context).edit().putLong("dueAt", dueAt).putBoolean("unmetered", unmetered).apply()
    arm(context)
  }

  /** The next job: soon when something is left in line, and otherwise when it is time. */
  @Synchronized
  internal fun arm(context: Context) {
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
    val now = running
    val dueAt = dueAt(context)
    for (id in JOBS) if (id != now) scheduler.cancel(id)
    if (dueAt == 0L) return
    // While one runs it plans the next one again as it ends, when it knows what is left.
    val isLeft = now == null && (Store.of(context).nextJob() != null || Checks.hasWork(context))
    val untilDue = (dueAt - System.currentTimeMillis()).coerceAtLeast(0)
    val job = JobInfo.Builder(JOBS.first { it != last }, ComponentName(context, AwayWorkService::class.java))
      .setMinimumLatency(if (isLeft) minOf(untilDue, GO_ON_MS) else untilDue)
      .setRequiredNetworkType(if (prefs(context).getBoolean("unmetered", true)) JobInfo.NETWORK_TYPE_UNMETERED else JobInfo.NETWORK_TYPE_ANY)
      .setPersisted(true)
      .build()
    scheduler.schedule(job)
  }
}

class AwayWorkService : JobService() {
  @Volatile private var stopped = false
  /** On the main thread only. */
  private var isOver = false
  private val main = Handler(Looper.getMainLooper())
  private val outOfTime = Runnable { end() }

  override fun onStartJob(params: JobParameters): Boolean {
    stopped = false
    isOver = false
    AwayWork.running = params.jobId
    main.postDelayed(outOfTime, TIME_MS)
    if (AwayWork.dueAt(this) > System.currentTimeMillis()) work(params)
    else if (!Headless.run(this, "schedule") { work(params) }) work(params)
    return true
  }

  /** Android wants it over, or the time is nearly up: what goes on keeps its place in line. */
  private fun end() {
    if (stopped) return
    stopped = true
    thread {
      Downloads.later(applicationContext)
      Checks.makeWay()
    }
  }

  override fun onStopJob(params: JobParameters): Boolean {
    end()
    main.removeCallbacks(outOfTime)
    over()
    return false
  }

  private fun over() {
    isOver = true
    AwayWork.running = null
    thread { AwayWork.arm(applicationContext) }
  }

  private fun work(params: JobParameters) {
    thread(name = "grabberx.away") {
      val context = applicationContext
      val ended = mutableListOf<Job>()
      var hasChecked = false
      try {
        val store = Store.of(context)
        while (!stopped) {
          val job = store.nextJob()
          if (job != null) {
            if (Downloads.run(context, job)) store.job(job.id)?.let(ended::add)
          } else if (Checks.hasWork(context)) {
            hasChecked = true
            Checks.step(context) { stopped }
          } else break
        }
        if (ended.isNotEmpty()) WorkService.tellEnds(context, ended)
        if (hasChecked && !Checks.hasWork(context)) Checks.takeFound(context)?.let { (found, asked) -> RunWatch.tellFoundHere(context, found, asked) }
        if (!stopped) Sync.run(context) { stopped }
      } catch (error: Exception) {
        Log.w(ServicePrefs.TAG, "The updates with the app closed didn't finish.", error)
      }
      SyncJobService.schedule(context)
      main.post {
        main.removeCallbacks(outOfTime)
        // Android was told already when it was Android that ended it.
        if (isOver) return@post
        jobFinished(params, false)
        over()
      }
    }
  }

  companion object {
    /** Android stops a job after ten minutes. */
    private const val TIME_MS = 9 * 60 * 1000L
  }
}
