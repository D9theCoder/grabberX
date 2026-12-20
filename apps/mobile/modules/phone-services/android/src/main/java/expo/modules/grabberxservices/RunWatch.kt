package expo.modules.grabberxservices

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/** Android starts this for each check, on its own schedule, with the app open or not. */
class RunWatchService : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    Thread {
      val busy = try {
        RunWatch.check(applicationContext)
      } catch (error: Exception) {
        Log.w(ServicePrefs.TAG, "The download check failed.", error)
        false
      }
      jobFinished(params, false)
      // While something downloads, look again soon rather than at the next quarter hour. After jobFinished: scheduling
      // the job that is running now would stop it first.
      if (busy) RunWatch.checkSoon(applicationContext, RunWatch.BUSY_SECONDS)
    }.start()
    return true
  }

  override fun onStopJob(params: JobParameters): Boolean = false
}

/**
 * Asks the PC which downloads ended since the last look and tells the person, as their choice in Settings says: every
 * run that ends, or only those that fail. The PC never reaches the phone, so the phone asks: every 15 minutes (Android's
 * shortest), and every minute or so while a run is going.
 */
object RunWatch {
  const val BUSY_SECONDS = 60
  private const val PERIODIC_JOB = 0x67780001
  private const val SOON_JOB = 0x67780002
  private const val CHANNEL = "grabberx.downloads"
  private const val SUMMARY_ID = 0x67780003
  /** More runs than this ending at once, as a scheduled update does, make one notification instead of many. */
  private const val SEPARATE_AT_MOST = 3
  private const val TIMEOUT_MS = 5000
  private val ACTIVE = setOf("queued", "running", "stopping")
  private val ENDED = setOf("done", "failed", "stopped", "interrupted")

  /** Starts or stops the quarter-hourly check to match the person's choice and the pairing. */
  fun schedule(context: Context, hasSession: Boolean? = null) {
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
    val prefs = ServicePrefs(context)
    if (prefs.choice(ServicePrefs.NOTIFY) == "off" || !(hasSession ?: (prefs.session() != null))) {
      scheduler.cancel(PERIODIC_JOB)
      scheduler.cancel(SOON_JOB)
      return
    }
    if (scheduler.getPendingJob(PERIODIC_JOB) != null) return
    val job = JobInfo.Builder(PERIODIC_JOB, ComponentName(context, RunWatchService::class.java))
      .setPeriodic(15 * 60 * 1000L)
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .setPersisted(true)
      .build()
    scheduler.schedule(job)
  }

  /** One extra look in about `seconds`, replacing any already waiting. */
  fun checkSoon(context: Context, seconds: Int) {
    val prefs = ServicePrefs(context)
    if (prefs.choice(ServicePrefs.NOTIFY) == "off" || prefs.session() == null) return
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
    val job = JobInfo.Builder(SOON_JOB, ComponentName(context, RunWatchService::class.java))
      .setMinimumLatency(seconds.coerceAtLeast(0) * 1000L)
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .build()
    scheduler.schedule(job)
  }

  /** One look. True while a run is still queued or going, so the caller looks again soon. */
  fun check(context: Context): Boolean {
    val prefs = ServicePrefs(context)
    val mode = prefs.choice(ServicePrefs.NOTIFY)
    if (mode == "off") return false
    val session = prefs.session() ?: return false
    // Away from the PC's network this fails within the timeout; the next look tries again.
    val body = get("${session.baseUrl}/m/api/downloads", session.token) ?: return false
    val runs = JSONObject(body).optJSONArray("runs") ?: return false

    val seen = prefs.seen()
    val primed = prefs.primed
    val ended = mutableListOf<JSONObject>()
    var busy = false
    // Newest first, as the PC sends them; kept oldest first so the oldest are the ones forgotten.
    for (index in runs.length() - 1 downTo 0) {
      val run = runs.optJSONObject(index) ?: continue
      val status = run.optString("status")
      if (status in ACTIVE) busy = true
      if (status !in ENDED) continue
      val id = run.optString("id").takeIf { it.isNotEmpty() } ?: continue
      if (seen.remove(id).also { seen.add(id) }) continue
      if (primed && worthTelling(run, mode)) ended.add(run)
    }
    prefs.saveSeen(seen)
    if (ended.isNotEmpty()) post(context, ended.asReversed())
    return busy
  }

  private fun worthTelling(run: JSONObject, mode: String): Boolean {
    if (run.optBoolean("simulate")) return false
    return when (run.optString("status")) {
      "failed", "interrupted" -> true
      // Files that failed in a run that otherwise finished are a failure too. A scheduled update that found nothing
      // new is no news.
      "done" -> failedFiles(run) > 0 || (mode == "all" && (saved(run) > 0 || !run.optBoolean("scheduled")))
      else -> false
    }
  }

  private fun saved(run: JSONObject): Int = run.optJSONObject("counts")?.optInt("saved") ?: 0

  private fun failedFiles(run: JSONObject): Int = run.optJSONObject("counts")?.optInt("failed") ?: 0

  private fun failure(run: JSONObject): Boolean = run.optString("status") != "done" || failedFiles(run) > 0

  private fun get(url: String, token: String): String? {
    val connection = try {
      URL(url).openConnection() as HttpURLConnection
    } catch (error: IOException) {
      return null
    }
    return try {
      connection.connectTimeout = TIMEOUT_MS
      connection.readTimeout = TIMEOUT_MS
      connection.instanceFollowRedirects = false
      connection.setRequestProperty("Cookie", "gather_m=$token")
      if (connection.responseCode != 200) null else connection.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
    } catch (error: IOException) {
      null
    } finally {
      connection.disconnect()
    }
  }

  private fun post(context: Context, runs: List<JSONObject>) {
    val manager = NotificationManagerCompat.from(context)
    // Turned off for the app in Android's settings, or never allowed on Android 13 and later.
    if (!manager.areNotificationsEnabled()) return
    makeChannel(context)
    try {
      if (runs.size > SEPARATE_AT_MOST) {
        val failed = runs.count { failure(it) }
        val finished = runs.size - failed
        val text = listOfNotNull(
          if (finished > 0) "$finished finished" else null,
          if (failed > 0) "$failed failed" else null,
        ).joinToString(", ")
        manager.notify(SUMMARY_ID, build(context, "${runs.size} downloads ended", text, "grabberx://history"))
        return
      }
      for (run in runs) {
        val id = run.optString("id")
        val (title, text) = wordsFor(run)
        manager.notify(id.hashCode(), build(context, title, text, "grabberx://history/${Uri.encode(id)}"))
      }
    } catch (error: SecurityException) {
      // The permission was taken back between the check above and now.
    }
  }

  private fun wordsFor(run: JSONObject): Pair<String, String> {
    val account = run.optString("account").ifEmpty { "A download" }
    val scheduled = run.optBoolean("scheduled")
    return when (run.optString("status")) {
      "done" -> {
        val saved = saved(run)
        val what = when (saved) {
          0 -> "nothing new"
          1 -> "1 new file"
          else -> "$saved new files"
        }
        val failed = failedFiles(run)
        val also = if (failed > 0) ", $failed couldn't be downloaded" else ""
        account to if (scheduled) "Scheduled update finished: $what$also." else "Finished: $what$also."
      }
      "interrupted" -> "$account was cut off" to "grabberX restarted on the PC during this download."
      else -> {
        val reason = run.optString("errorMessage").ifEmpty { "Open it in History for the details." }
        (if (scheduled) "Scheduled update of $account failed" else "$account failed") to reason
      }
    }
  }

  private fun build(context: Context, title: String, text: String, link: String) =
    NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.grabberx_notify)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setAutoCancel(true)
      .setContentIntent(open(context, link))
      .build()

  /** Opens the app where the link says, as expo-router reads its own scheme. */
  private fun open(context: Context, link: String): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse(link))
      .setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(context, link.hashCode(), intent, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
  }

  private fun makeChannel(context: Context) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    val manager = context.getSystemService(NotificationManager::class.java) ?: return
    if (manager.getNotificationChannel(CHANNEL) != null) return
    val channel = NotificationChannel(CHANNEL, "Downloads", NotificationManager.IMPORTANCE_DEFAULT)
    channel.description = "When a download or scheduled update on the PC ends."
    manager.createNotificationChannel(channel)
  }
}
