package expo.modules.grabberxdownloads

import java.util.Timer
import java.util.TimerTask

/** Tells the open app what changed: "jobs", "files", "accounts", "sync" or "check". Many changes at once make one message. */
object Changes {
  private const val GATHER_MS = 400L
  private val timer = Timer("grabberx.changes", true)
  private val waiting = mutableSetOf<String>()
  @Volatile var listener: ((Set<String>) -> Unit)? = null

  fun tell(what: String) {
    if (listener == null) return
    synchronized(waiting) {
      val first = waiting.isEmpty()
      waiting.add(what)
      if (!first) return
    }
    timer.schedule(
      object : TimerTask() {
        override fun run() {
          val all = synchronized(waiting) { waiting.toSet().also { waiting.clear() } }
          listener?.invoke(all)
        }
      },
      GATHER_MS,
    )
  }
}
