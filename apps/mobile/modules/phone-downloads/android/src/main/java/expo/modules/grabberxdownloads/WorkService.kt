package expo.modules.grabberxdownloads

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
import android.net.Uri
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import expo.modules.grabberxservices.R as ServicesR
import expo.modules.grabberxservices.ServicePrefs
import kotlin.concurrent.thread
import org.json.JSONObject

/** Keeps the phone's downloads and its sync going with the app closed, behind a notification, and ends with them. */
class WorkService : Service() {
  private var downloading: Thread? = null
  private var syncing: Thread? = null
  @Volatile private var syncAgain = false
  private var latest = 0
  @Volatile private var over = false
  private var wakeLock: PowerManager.WakeLock? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    latest = startId
    val type = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC else 0
    try {
      ServiceCompat.startForeground(this, NOTIFICATION, notification(this), type)
    } catch (error: Exception) {
      // Android 15 gives an app 6 hours a day in the background; what is in line waits for the app to be opened.
      Log.w(TAG, "Android didn't let the downloads go on.", error)
      stopSelf()
      return START_NOT_STICKY
    }
    current = this
    intent?.getStringExtra(STOP)?.let { id -> thread { if (id == CHECK) Checks.stop(this) else Downloads.stop(this, id) } }
    if (wakeLock == null) {
      wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "grabberx:downloads").apply {
        setReferenceCounted(false)
        acquire(7 * 60 * 60 * 1000L)
      }
    }
    ensure()
    return START_NOT_STICKY
  }

  @Synchronized
  private fun ensure() {
    if (over) return
    val hasJob = Store.of(this).nextJob() != null
    // A download never waits for a check.
    if (hasJob) Checks.makeWay()
    if (downloading?.isAlive != true && (hasJob || Checks.hasWork(this))) {
      downloading = thread(name = "grabberx.downloads") {
        val store = Store.of(this)
        while (!over) {
          val job = store.nextJob()
          if (job == null) {
            if (!Checks.hasWork(this)) break
            Checks.step(this) { over }
          } else if (Downloads.run(this, job)) {
            tellEnd(this, job.id)
            sync()
          }
        }
        settle(Thread.currentThread())
      }
    }
    sync()
    settle(null)
  }

  @Synchronized
  private fun sync() {
    if (over) return
    // One that is going may be past the run that just ended.
    syncAgain = true
    if (syncing?.isAlive == true) return
    syncing = thread(name = "grabberx.sync") {
      while (syncAgain && !over) {
        syncAgain = false
        Sync.run(this) { over }
      }
      settle(Thread.currentThread())
    }
  }

  /** Ends the service when nothing is left. `ending` is the thread that asks, which does nothing more after it. */
  @Synchronized
  private fun settle(ending: Thread?) {
    if (ending != null && ending === downloading) downloading = null
    if (ending != null && ending === syncing) {
      syncing = null
      if (syncAgain) return sync()
    }
    if (downloading?.isAlive == true || syncing?.isAlive == true) return
    if (!over && (Store.of(this).nextJob() != null || Checks.hasWork(this))) return ensure()
    // False when a new start is on its way, which then finds everything idle and begins again.
    if (stopSelfResult(latest)) over = true
    SyncJobService.schedule(this)
  }

  /** Android's limit for this kind of work. It must be gone within seconds. */
  override fun onTimeout(startId: Int, fgsType: Int) {
    over = true
    thread {
      Downloads.later(this)
      Checks.makeWay()
    }
    stopSelf()
  }

  override fun onDestroy() {
    over = true
    Checks.makeWay()
    if (current === this) current = null
    wakeLock?.release()
    wakeLock = null
    super.onDestroy()
  }

  companion object {
    private const val CHANNEL = "grabberx.phone-downloads"
    private const val ENDED = "grabberx.phone-ended"
    private const val NOTIFICATION = 0x67780010
    private const val SCHEDULED = 0x67780014
    private const val STOP = "stop"
    /** In place of a download's id. */
    private const val CHECK = "check"
    @Volatile private var current: WorkService? = null

    /** Begins whatever is in line. Only while the app is open: Android refuses it from the background, where only a job of its own goes on (AwayWork.kt). */
    fun start(context: Context): Boolean = try {
      ContextCompat.startForegroundService(context, Intent(context, WorkService::class.java))
      true
    } catch (error: Exception) {
      val taken = AwayWork.running != null
      if (!taken) Log.w(TAG, "The downloads couldn't start.", error)
      taken
    }

    fun refresh(context: Context) {
      if (current == null) return
      context.getSystemService(NotificationManager::class.java)?.notify(NOTIFICATION, notification(context))
    }

    private fun notification(context: Context): Notification {
      val manager = context.getSystemService(NotificationManager::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(CHANNEL) == null) {
        val channel = NotificationChannel(CHANNEL, "Downloads on this phone", NotificationManager.IMPORTANCE_LOW)
        channel.description = "Shown while this phone downloads, checks for new posts, or sends files to the PC."
        manager.createNotificationChannel(channel)
      }
      val store = Store.of(context)
      val job = store.jobs(50).lastOrNull { it.status in setOf("running", "stopping") } ?: store.nextJob()
      val builder = NotificationCompat.Builder(context, CHANNEL)
        .setSmallIcon(ServicesR.drawable.grabberx_notify)
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .setSilent(true)
        .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        .setContentIntent(open(context, if (job == null) "grabberx://" else "grabberx://history"))
      if (job == null && Checks.hasWork(context)) {
        val check = JSONObject(Checks.json(context))
        val (checked, total) = check.optInt("checked") to check.optInt("total")
        return builder.setContentTitle("Checking for new posts")
          .setContentText(check.optString("hold").ifEmpty { "$checked of $total accounts" })
          .setProgress(total, checked, false)
          .addAction(0, "Stop", stopping(context, CHECK))
          .build()
      }
      if (job == null) {
        val (count, _) = store.waiting()
        return builder.setContentTitle("Syncing with your PC")
          .setContentText(if (count == 0) "Checking what's new" else if (count == 1) "1 file to send" else "$count files to send")
          .build()
      }
      val files = if (job.saved == 1) "1 new file" else "${job.saved} new files"
      return builder.setContentTitle("Downloading ${job.folder}")
        .setContentText(Downloads.hold ?: files)
        .addAction(0, "Stop", stopping(context, job.id))
        .build()
    }

    private fun stopping(context: Context, id: String): PendingIntent = PendingIntent.getService(
      context,
      id.hashCode(),
      Intent(context, WorkService::class.java).putExtra(STOP, id).setData(Uri.parse("grabberx://stop/${Uri.encode(id)}")),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )

    /** Says how a download ended, as the person chose for the PC's downloads. */
    private fun tellEnd(context: Context, id: String) {
      val mode = ServicePrefs(context).choice(ServicePrefs.NOTIFY)
      val job = Store.of(context).job(id) ?: return
      val bad = job.status == "failed" || job.failed > 0
      if (mode == "off" || job.simulate || job.status == "stopped" || (mode == "failed" && !bad)) return
      // That a scheduled one found nothing is no news.
      if (id.startsWith(AwayWork.AUTO) && !bad && job.saved == 0) return
      val files = when (job.saved) {
        0 -> "nothing new"
        1 -> "1 new file"
        else -> "${job.saved} new files"
      }
      val isWhole = job.status != "failed" || job.reason?.startsWith(Downloads.MISSING_FILES) == true
      val text = when {
        !isWhole -> "Open it in History for the details."
        job.failed > 0 -> "Finished: $files, ${job.failed} couldn't be downloaded."
        bad -> "Finished: $files, and some still couldn't be downloaded."
        else -> "Finished: $files."
      }
      val title = if (!isWhole) "${job.folder} failed on this phone" else job.folder
      say(context, id.hashCode(), title, text)
    }

    private fun say(context: Context, id: Int, title: String, text: String) {
      val manager = context.getSystemService(NotificationManager::class.java)
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && manager.getNotificationChannel(ENDED) == null) {
        manager.createNotificationChannel(NotificationChannel(ENDED, "Finished on this phone", NotificationManager.IMPORTANCE_DEFAULT))
      }
      val notice = NotificationCompat.Builder(context, ENDED)
        .setSmallIcon(ServicesR.drawable.grabberx_notify)
        .setContentTitle(title)
        .setContentText(text)
        .setAutoCancel(true)
        .setContentIntent(open(context, "grabberx://history"))
        .build()
      manager.notify(id, notice)
    }

    /** What a job of Android's did with the app closed: one notification for all it did by itself, as the PC's schedule has. */
    internal fun tellEnds(context: Context, jobs: List<Job>) {
      val (auto, asked) = jobs.filter { it.status == "done" || it.status == "failed" }.partition { it.id.startsWith(AwayWork.AUTO) }
      for (job in asked) tellEnd(context, job.id)
      val prefs = ServicePrefs(context)
      val mode = prefs.choice(ServicePrefs.NOTIFY)
      val failed = auto.count { it.status == "failed" || it.failed > 0 }
      val saved = auto.sumOf { it.saved }
      val from = auto.count { it.saved > 0 }
      val tellsNew = saved > 0 && (mode == "all" || prefs.choice(ServicePrefs.NOTIFY_NEW) == "on")
      val tellsFailed = failed > 0 && mode != "off"
      if (!tellsNew && !tellsFailed) return
      val text = listOfNotNull(
        if (tellsNew) "${if (saved == 1) "1 new file" else "$saved new files"} from ${if (from == 1) auto.first { it.saved > 0 }.folder else "$from accounts"}." else null,
        if (tellsFailed) "${if (failed == 1) "1 account" else "$failed accounts"} couldn't be updated in full." else null,
      ).joinToString(" ")
      say(context, SCHEDULED, "Scheduled update on this phone", text)
    }

    private fun open(context: Context, link: String): PendingIntent {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link))
        .setPackage(context.packageName)
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
      return PendingIntent.getActivity(context, link.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
    }
  }
}

/** While files wait for the PC, Android starts this every 15 minutes to see whether it is back. */
class SyncJobService : JobService() {
  @Volatile private var stopped = false

  override fun onStartJob(params: JobParameters): Boolean {
    thread {
      Sync.run(applicationContext) { stopped }
      jobFinished(params, false)
      if (Store.of(applicationContext).unsyncedJobs().isEmpty()) getSystemService(JobScheduler::class.java)?.cancel(JOB)
    }
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean {
    stopped = true
    return false
  }

  companion object {
    private const val JOB = 0x67780011

    fun schedule(context: Context) {
      val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
      if (Store.of(context).unsyncedJobs().isEmpty()) return scheduler.cancel(JOB)
      if (scheduler.getPendingJob(JOB) != null) return
      val job = JobInfo.Builder(JOB, ComponentName(context, SyncJobService::class.java))
        .setPeriodic(15 * 60 * 1000L)
        .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
        .setPersisted(true)
        .build()
      scheduler.schedule(job)
    }
  }
}
