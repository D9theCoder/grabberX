package expo.modules.grabberxservices

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobScheduler
import android.app.job.JobService
import android.content.BroadcastReceiver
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
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject

/** Android starts this for each check, on its own schedule, with the app open or not. */
class RunWatchService : JobService() {
  override fun onStartJob(params: JobParameters): Boolean {
    Thread {
      val busy = try {
        if (params.jobId == RunWatch.UPDATE_JOB) RunWatch.updateAll(applicationContext) else RunWatch.check(applicationContext)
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

/** Update all in the notification. The request goes in a job, which may wait for the network and take its time. */
class UpdateAllReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) = RunWatch.updateSoon(context.applicationContext)
}

/**
 * Asks the PC which downloads ended since the last look and tells the person, as their choice in Settings says: every
 * run that ends, or only those that fail. The PC never reaches the phone, so the phone asks: every 15 minutes (Android's
 * shortest), and every minute or so while a run is going. In the same way it tells which accounts the PC's Check for
 * updates found new posts for, once for each account until it was updated.
 */
object RunWatch {
  const val BUSY_SECONDS = 60
  private const val PERIODIC_JOB = 0x67780001
  private const val SOON_JOB = 0x67780002
  const val UPDATE_JOB = 0x67780005
  private const val NEW_ID = 0x67780006
  private const val CHANNEL = "grabberx.downloads"
  private const val SUMMARY_ID = 0x67780003
  /** More runs than this ending at once, as a scheduled update does, make one notification instead of many. */
  private const val SEPARATE_AT_MOST = 3
  private const val NAMED_AT_MOST = 3
  private const val TIMEOUT_MS = 5000
  /** The PC queues every account before it answers. */
  private const val UPDATE_TIMEOUT_MS = 60_000
  private val ACTIVE = setOf("queued", "running", "stopping")
  private val ENDED = setOf("done", "failed", "stopped", "interrupted")

  private fun off(prefs: ServicePrefs) = prefs.choice(ServicePrefs.NOTIFY) == "off" && prefs.choice(ServicePrefs.NOTIFY_NEW) != "on"

  /** Starts or stops the quarter-hourly check to match the person's choice and the pairing. */
  fun schedule(context: Context, hasSession: Boolean? = null) {
    val scheduler = context.getSystemService(JobScheduler::class.java) ?: return
    val prefs = ServicePrefs(context)
    if (off(prefs) || !(hasSession ?: (prefs.session() != null))) {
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
    if (off(prefs) || prefs.session() == null) return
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
    val session = prefs.session() ?: return false
    val mode = prefs.choice(ServicePrefs.NOTIFY)
    val checking = prefs.choice(ServicePrefs.NOTIFY_NEW) == "on" && lookForNew(context, prefs, session)
    return (mode != "off" && lookAtRuns(context, prefs, session, mode)) || checking
  }

  /** Tells which accounts the PC's last check found new posts for. True while it is still checking. */
  private fun lookForNew(context: Context, prefs: ServicePrefs, session: PcSession): Boolean {
    val body = get("${session.baseUrl}/m/api/account", session.token) ?: return false
    val answer = JSONObject(body)
    val check = answer.optJSONObject("check") ?: return false
    // Half a check would make a notification for each part of it.
    if (check.optString("status") == "checking") return true
    val accounts = answer.optJSONArray("accounts")
    val paused = (0 until (accounts?.length() ?: 0)).mapNotNull { accounts?.optJSONObject(it) }
      .filter { it.optBoolean("paused") }.map { it.optString("folder") }.toSet()
    val results = check.optJSONArray("results")
    val waiting = (0 until (results?.length() ?: 0)).mapNotNull { results?.optJSONObject(it) }
      .filter { it.optString("state") == "stale" }.map { it.optString("folder") }.filter { it.isNotEmpty() && it !in paused }
    val told = prefs.told()
    prefs.saveTold(waiting)
    if (waiting.isEmpty()) NotificationManagerCompat.from(context).cancel(NEW_ID)
    else if (told != null && waiting.any { it !in told }) postNew(context, waiting)
    return false
  }

  /** What Update all stands for: the accounts that were in the notification. */
  fun updateAll(context: Context): Boolean {
    val prefs = ServicePrefs(context)
    val session = prefs.session() ?: return false
    val accounts = prefs.told().orEmpty()
    if (accounts.isEmpty()) return false
    val request = JSONObject().put("action", "accounts.update").put("accounts", JSONArray(accounts))
    val (status, body) = post("${session.baseUrl}/m/api/act", session.token, request.toString())
    val answer = try { JSONObject(body) } catch (error: JSONException) { JSONObject() }
    if (status != 200) {
      val reason = answer.optString("error").ifEmpty { "Your PC didn't answer. Open grabberX to try again." }
      tell(context, build(context, "The updates didn't start", reason, "grabberx://updates"))
      return false
    }
    val started = answer.optInt("started")
    tell(context, build(context, if (started == 1) "1 update started" else "$started updates started", "Your PC is downloading the new posts.", "grabberx://updates"))
    return true
  }

  fun updateSoon(context: Context) {
    val job = JobInfo.Builder(UPDATE_JOB, ComponentName(context, RunWatchService::class.java))
      .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
      .build()
    context.getSystemService(JobScheduler::class.java)?.schedule(job)
  }

  private fun postNew(context: Context, accounts: List<String>) {
    val title = if (accounts.size == 1) "${accounts[0]} has new posts" else "${accounts.size} accounts have new posts"
    val named = accounts.take(NAMED_AT_MOST).joinToString(", ")
    val text = when {
      accounts.size == 1 -> "Your PC found them in its last check."
      accounts.size > NAMED_AT_MOST -> "$named and ${accounts.size - NAMED_AT_MOST} more"
      else -> named
    }
    val intent = PendingIntent.getBroadcast(
      context,
      UPDATE_JOB,
      Intent(context, UpdateAllReceiver::class.java),
      PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
    )
    val action = NotificationCompat.Action.Builder(0, if (accounts.size == 1) "Update" else "Update all", intent)
      // Not from a locked phone in someone else's hand.
      .setAuthenticationRequired(true)
      .build()
    tell(context, builder(context, title, text, "grabberx://updates").addAction(action).build())
  }

  /** New posts this phone found itself while the PC was away. What the PC finds of the same accounts later is no news then. */
  fun tellFoundHere(context: Context, found: List<String>, asked: List<String>) {
    val prefs = ServicePrefs(context)
    val told = prefs.told().orEmpty()
    prefs.saveTold((told - asked.toSet()) + found)
    if (prefs.choice(ServicePrefs.NOTIFY_NEW) != "on" || found.none { it !in told }) return
    val title = if (found.size == 1) "${found[0]} has new posts" else "${found.size} accounts have new posts"
    val named = found.take(NAMED_AT_MOST).joinToString(", ")
    val text = when {
      found.size == 1 -> "This phone found them while your PC is away."
      found.size > NAMED_AT_MOST -> "$named and ${found.size - NAMED_AT_MOST} more"
      else -> named
    }
    tell(context, build(context, title, text, "grabberx://updates"))
  }

  private fun tell(context: Context, notification: Notification) {
    val manager = NotificationManagerCompat.from(context)
    if (!manager.areNotificationsEnabled()) return
    makeChannel(context)
    try {
      manager.notify(NEW_ID, notification)
    } catch (error: SecurityException) {
      // The permission was taken back between the check above and now.
    }
  }

  private fun lookAtRuns(context: Context, prefs: ServicePrefs, session: PcSession, mode: String): Boolean {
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

  /** The answer's status and body; 0 when the PC wasn't reached. */
  private fun post(url: String, token: String, json: String): Pair<Int, String> {
    val connection = try {
      URL(url).openConnection() as HttpURLConnection
    } catch (error: IOException) {
      return 0 to ""
    }
    return try {
      connection.requestMethod = "POST"
      connection.connectTimeout = TIMEOUT_MS
      connection.readTimeout = UPDATE_TIMEOUT_MS
      connection.instanceFollowRedirects = false
      connection.doOutput = true
      connection.setRequestProperty("Cookie", "gather_m=$token")
      connection.setRequestProperty("Content-Type", "application/json")
      connection.outputStream.use { it.write(json.toByteArray(Charsets.UTF_8)) }
      val status = connection.responseCode
      val stream = if (status < 400) connection.inputStream else connection.errorStream
      status to (stream?.use { it.readBytes().toString(Charsets.UTF_8) } ?: "")
    } catch (error: IOException) {
      0 to ""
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

  private fun build(context: Context, title: String, text: String, link: String) = builder(context, title, text, link).build()

  private fun builder(context: Context, title: String, text: String, link: String) =
    NotificationCompat.Builder(context, CHANNEL)
      .setSmallIcon(R.drawable.grabberx_notify)
      .setContentTitle(title)
      .setContentText(text)
      .setStyle(NotificationCompat.BigTextStyle().bigText(text))
      .setAutoCancel(true)
      .setContentIntent(open(context, link))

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
    channel.description = "When a download or scheduled update on the PC ends, or its check finds new posts."
    manager.createNotificationChannel(channel)
  }
}
