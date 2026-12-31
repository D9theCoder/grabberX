package expo.modules.grabberxservices

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.facebook.react.ReactApplication
import com.facebook.react.ReactInstanceEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext
import com.facebook.react.jstasks.HeadlessJsTaskEventListener

/** What is said of the saving, and how far it is; no bar without a total. */
data class SavingNote(val text: String, val done: Int, val total: Int)

/**
 * What the app's saving needs of Android with the app off the screen (ADR-41). The saving itself is JavaScript
 * (`src/state/saving.ts`), the same with and without screens. This keeps the process and the CPU awake for it, and
 * React Native's timers, which stop with the screen unless a headless task runs.
 */
object Saving {
  /** Also in `src/entry.ts`. */
  private const val TASK = "GrabberxSaving"
  private const val CHANNEL = "grabberx.saving"
  const val NOTIFICATION = 0x67780020
  private const val PERIODIC_JOB = 0x67780021
  private const val SOON_JOB = 0x67780022
  private const val HOUR_MS = 60 * 60 * 1000L
  private const val SOON_MS = 60 * 1000L
  /** Android's own questions and the share sheet take the app off the screen for a moment, which needs no notification. */
  private const val SETTLE_MS = 1000L

  private val main = Handler(Looper.getMainLooper())
  private var show: Runnable? = null
  @Volatile private var note = SavingNote("", 0, 0)

  @Volatile var wanted = false
    private set

  /** How the app's JavaScript hears that saving has to end; null while there is none. */
  @Volatile var onStop: ((String) -> Unit)? = null

  /** Called as the app leaves the screen, the only moment from which Android lets a service start. */
  fun begin(context: ReactContext, first: SavingNote) {
    note = first
    wanted = true
    val app = context.applicationContext
    main.post {
      if (!wanted) return@post
      task(context, "hold")
      show?.let(main::removeCallbacks)
      show = Runnable { start(app) }.also { main.postDelayed(it, SETTLE_MS) }
    }
  }

  private fun start(app: Context) {
    if (!wanted) return
    try {
      ContextCompat.startForegroundService(app, Intent(app, SavingService::class.java))
    } catch (error: Exception) {
      Log.w(ServicePrefs.TAG, "Android didn't let the saving go on.", error)
      stop("system")
    }
  }

  fun tell(context: Context, next: SavingNote) {
    note = next
    if (SavingService.current == null) return
    context.getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION, notification(context))
  }

  fun end() {
    wanted = false
    main.post {
      show?.let(main::removeCallbacks)
      show = null
      // One still starting ends itself: stopped before it shows its notification, Android would end the whole app.
      if (!wanted) SavingService.current?.stopSelf()
    }
  }

  /** Tells the app's JavaScript, which then calls [end]. */
  fun stop(reason: String) {
    onStop?.invoke(reason)
  }

  /** Runs the app's JavaScript as a headless task of this `kind`. On the main thread. */
  fun task(context: ReactContext, kind: String): Int {
    val data = Arguments.createMap().apply { putString("kind", kind) }
    return HeadlessJsTaskContext.getInstance(context).startTask(HeadlessJsTaskConfig(TASK, data, 0, true))
  }

  /**
   * Looks for new files about every hour with the app closed, and `soon` once more. Both only on a network that isn't
   * metered, as nothing shows that they run.
   */
  fun plan(context: Context, periodic: Boolean, soon: Boolean, charging: Boolean) {
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
    fun job(id: Int) = JobInfo.Builder(id, ComponentName(context, SavingJobService::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_UNMETERED)
      .setRequiresCharging(charging)
      .apply { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) setRequiresBatteryNotLow(true) }
    if (!periodic) {
      scheduler.cancel(PERIODIC_JOB)
    } else if (scheduler.getPendingJob(PERIODIC_JOB)?.isRequireCharging != charging) {
      // Planned again only when it changes: each time starts its hour over.
      scheduler.schedule(job(PERIODIC_JOB).setPeriodic(HOUR_MS).setPersisted(true).build())
    }
    if (soon) scheduler.schedule(job(SOON_JOB).setMinimumLatency(SOON_MS).build()) else scheduler.cancel(SOON_JOB)
  }

  fun notification(context: Context): Notification {
    val manager = context.getSystemService(NotificationManager::class.java)
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL) == null) {
      val channel = NotificationChannel(CHANNEL, "Saving to this phone", NotificationManager.IMPORTANCE_LOW)
      channel.description = "Shown while thumbnails and files are saved with grabberX off the screen."
      manager.createNotificationChannel(channel)
    }
    val flags = PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    val stop = PendingIntent.getService(context, 0, Intent(context, SavingService::class.java).setAction(SavingService.STOP), flags)
    val open = context.packageManager.getLaunchIntentForPackage(context.packageName)
      ?.let { PendingIntent.getActivity(context, 0, it, flags) }
    val said = note
    return NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.grabberx_notify)
      .setContentTitle("Saving to this phone")
      .setContentText(said.text)
      .setOngoing(true)
      .setOnlyAlertOnce(true)
      .setSilent(true)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .setContentIntent(open)
      .apply { if (said.total > 0) setProgress(said.total, said.done, false) }
      .addAction(0, "Stop", stop)
      .build()
  }
}

/** Android lets the app go on for as long as this runs and shows its notification. */
class SavingService : Service() {
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
    try {
      ServiceCompat.startForeground(this, Saving.NOTIFICATION, Saving.notification(this), type)
    } catch (error: Exception) {
      // Android 15 gives an app 6 hours a day of this. The rest is saved with the app open, or by a job.
      Log.w(ServicePrefs.TAG, "Android didn't let the saving go on.", error)
      Saving.stop("system")
      stopSelf()
      return START_NOT_STICKY
    }
    if (intent?.action == STOP) Saving.stop("person")
    if (intent?.action == STOP || !Saving.wanted) {
      stopSelf()
      return START_NOT_STICKY
    }
    current = this
    if (wakeLock == null) {
      wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "grabberx:saving").apply {
        setReferenceCounted(false)
        acquire(7 * 60 * 60 * 1000L)
      }
    }
    return START_NOT_STICKY
  }

  /** Android's limit for this kind of work. It must be gone within seconds. */
  override fun onTimeout(startId: Int, fgsType: Int) {
    Saving.stop("system")
    stopSelf()
  }

  override fun onDestroy() {
    if (current === this) current = null
    wakeLock?.release()
    wakeLock = null
    super.onDestroy()
  }

  companion object {
    const val STOP = "stop"

    @Volatile var current: SavingService? = null
      private set
  }
}

/** Runs the app's JavaScript for a job, which may have to start it first. */
object Headless {
  /** False when it can't run at all; `done` is then never called. On the main thread. */
  fun run(service: JobService, kind: String, done: () -> Unit): Boolean {
    val host = (service.application as? ReactApplication)?.reactHost ?: return false
    val context = host.currentReactContext
    if (context != null) {
      run(context, kind, done)
      return true
    }
    host.addReactInstanceEventListener(object : ReactInstanceEventListener {
      override fun onReactContextInitialized(context: ReactContext) {
        host.removeReactInstanceEventListener(this)
        ContextCompat.getMainExecutor(service).execute { run(context, kind, done) }
      }
    })
    host.start()
    return true
  }

  private fun run(context: ReactContext, kind: String, done: () -> Unit) {
    val tasks = HeadlessJsTaskContext.getInstance(context)
    var id = -1
    tasks.addTaskEventListener(object : HeadlessJsTaskEventListener {
      override fun onHeadlessJsTaskStart(taskId: Int) = Unit

      override fun onHeadlessJsTaskFinish(taskId: Int) {
        if (taskId != id) return
        tasks.removeTaskEventListener(this)
        done()
      }
    })
    id = Saving.task(context, kind)
  }
}

/** Runs the app's JavaScript with the app closed, to save what is new on the PC. Android gives it 10 minutes. */
class SavingJobService : JobService() {
  override fun onStartJob(params: JobParameters): Boolean = Headless.run(this, "job") { jobFinished(params, false) }

  override fun onStopJob(params: JobParameters): Boolean {
    Saving.stop("job")
    return false
  }
}
