package expo.modules.grabberxdownloads

import android.content.Context
import android.net.ConnectivityManager
import android.util.Log
import java.io.File
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import org.json.JSONObject

/**
 * Check for updates on the phone itself (ADR-58). It goes on the thread of the downloads, which always come first, and
 * leaves nothing of itself in their records: no run in History, no file, and nothing in an account's archive.
 */
object Checks {
  private const val ACCOUNT_MS = 3 * 60 * 1000L
  private const val BEAT_MS = 25_000L
  private const val RETRY_MS = 10_000L

  private val waiter = Object()
  private var kept: CheckBook? = null
  @Volatile private var asking: AccountCheck? = null

  @Synchronized
  private fun book(context: Context): CheckBook = kept ?: CheckBook(File(Store.of(context).home, "check.json")).also { kept = it }

  fun json(context: Context): String = book(context).json()?.toString() ?: "null"

  fun hasWork(context: Context): Boolean = book(context).hasWork(System.currentTimeMillis())

  fun begin(context: Context, plan: JSONObject) {
    val before = asking
    book(context).begin(plan, System.currentTimeMillis())
    before?.end(AccountCheck.Cut.PUT_OFF)
    changed(context)
  }

  fun stop(context: Context) {
    book(context).stop(System.currentTimeMillis())
    makeWay()
    changed(context)
  }

  fun drop(context: Context, folder: String) {
    book(context).drop(folder)
    Changes.tell("check")
  }

  /** The accounts the last check found new posts for, and all it asked, once; null when there is nothing new to say. */
  internal fun takeFound(context: Context): Pair<List<String>, List<String>>? = book(context).takeFound()

  /** The account that is being asked keeps its place, and whatever waits looks again what comes next. */
  fun makeWay() {
    asking?.end(AccountCheck.Cut.PUT_OFF)
    synchronized(waiter) { waiter.notifyAll() }
  }

  private fun changed(context: Context) {
    Changes.tell("check")
    WorkService.refresh(context)
  }

  /** Asks the next account, or waits a little when none can be asked now. `isOver`: the service is ending. */
  fun step(context: Context, isOver: () -> Boolean) = synchronized(Downloads.turn) { ask(context, isOver) }

  private fun ask(context: Context, isOver: () -> Boolean) {
    val book = book(context)
    val item = book.next(System.currentTimeMillis())
    changed(context)
    if (item == null) return pause(context, isOver)
    if (!isOnline(context)) {
      book.hold = "Waiting for internet"
      changed(context)
      return pause(context, isOver)
    }

    val store = Store.of(context)
    val scratch = File(store.home, "check").apply { deleteRecursively() }
    val site = item.getString("site")
    lateinit var check: AccountCheck
    check = AccountCheck(
      item,
      scratch,
      { argv, sink -> Engine.run(context, argv, Sessions.forRun(context), sink = sink) },
      { endRun(context, check) },
      { argv -> Engine.pageStep(argv, item.getJSONObject("spec").toString()) },
    )
    asking = check
    // A stop or a download that came between reading the line and now had nothing to end yet.
    if (isOver() || !book.isGoing || store.nextJob() != null) check.end(AccountCheck.Cut.PUT_OFF)
    var clock: Thread? = null
    try {
      val busy = if (check.cut == null) leaseSite(context, site, "going", check.requests, 0) else null
      book.hold = busy
      if (busy != null) {
        changed(context)
        asking = null
        return pause(context, isOver)
      }
      if (check.cut == null) Engine.install(context)
      if (check.cut == null) copyArchive(store, item.getString("folder"), scratch)
      clock = thread(isDaemon = true, name = "grabberx.check-clock") { watch(context, site, check) }
      val facts = check.ask()
      val now = System.currentTimeMillis()
      when {
        facts == null -> Unit
        // It failed because the phone lost its connection, which says nothing of the account.
        facts.getBoolean("failed") && !isOnline(context) -> Unit
        check.cut == AccountCheck.Cut.LIMITED -> {
          if (facts.getInt("found") > 0) book.note(item, facts, now)
          book.limited(site, now + check.limitedForMs, now)
        }
        else -> book.note(item, facts, now)
      }
    } catch (error: Exception) {
      Log.w(TAG, "An account couldn't be checked.", error)
      if (check.cut != AccountCheck.Cut.PUT_OFF && isOnline(context)) {
        book.note(item, JSONObject().put("problem", error.message ?: "The check didn't finish."), System.currentTimeMillis())
      }
    } finally {
      asking = null
      clock?.interrupt()
      leaseSite(context, site, "end", check.requests, if (check.limitedForMs > 0) System.currentTimeMillis() + check.limitedForMs else 0)
      scratch.deleteRecursively()
      changed(context)
    }
  }

  /** Not the account's own: gallery-dl notes down in it what it would have downloaded. */
  private fun copyArchive(store: Store, folder: String, scratch: File) {
    if (!scratch.mkdirs()) throw java.io.IOException("There is no room for a check.")
    val lock = ArchiveLocks.of(folder)
    if (!lock.tryLock(30, TimeUnit.SECONDS)) throw java.io.IOException("Its records are in use. Check again.")
    try {
      val archive = store.archiveOf(folder)
      for (end in listOf("", "-wal", "-journal")) {
        val part = File(archive.path + end)
        if (part.exists()) part.copyTo(File(scratch, AccountCheck.ARCHIVE + end))
      }
    } finally {
      lock.unlock()
    }
  }

  /** Again every few seconds: a stop that lands while gallery-dl is being loaded finds nothing to end yet. */
  private fun endRun(context: Context, check: AccountCheck) {
    thread(isDaemon = true, name = "grabberx.check-stop") {
      while (asking === check) {
        Engine.stop(context)
        Thread.sleep(3000)
      }
    }
  }

  private fun watch(context: Context, site: String, check: AccountCheck) {
    try {
      val until = System.nanoTime() + ACCOUNT_MS * 1_000_000
      while (asking === check) {
        val left = (until - System.nanoTime()) / 1_000_000
        if (left <= 0) return check.end(AccountCheck.Cut.TIME)
        Thread.sleep(left.coerceAtMost(BEAT_MS))
        leaseSite(context, site, "going", check.requests, 0)
      }
    } catch (error: InterruptedException) {
      return
    }
  }

  private fun pause(context: Context, isOver: () -> Boolean) = synchronized(waiter) {
    if (!isOver() && book(context).isGoing && Store.of(context).nextJob() == null) waiter.wait(RETRY_MS)
  }

  private fun isOnline(context: Context) = context.getSystemService(ConnectivityManager::class.java)?.activeNetwork != null
}
