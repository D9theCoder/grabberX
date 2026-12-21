package expo.modules.grabberxsmooth

import android.content.ContentProvider
import android.content.ContentValues
import android.content.Context
import android.net.ConnectivityManager
import android.database.Cursor
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.ParcelFileDescriptor
import android.os.ProxyFileDescriptorCallback
import android.os.storage.StorageManager
import android.system.ErrnoException
import android.system.OsConstants
import android.util.Log
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.util.concurrent.ConcurrentHashMap

/** The PC's smooth copies this phone keeps, and the copies being played. One for the app. */
class Copies private constructor(private val context: Context) {
  private val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
  private val connectivity = context.getSystemService(ConnectivityManager::class.java)
  val store = CopyStore(File(context.cacheDir, "smooth-copies"), ::limit).apply { tidy(CopySession.PIECE_BYTES) }
  /** As far ahead as half of what isn't taken by copies kept by choice, so what is fetched ahead never pushes out what is about to play. */
  val sessions = CopySessions(store, PcCopyNetwork) { store.room() / 2 }
  val authority = "${context.packageName}.smoothcopy"

  fun limit(): Long = prefs.getLong(LIMIT_KEY, DEFAULT_LIMIT)

  /** The most the copies kept because they were played may take together, apart from `limit`. */
  fun playedLimit(): Long = prefs.getLong(PLAYED_LIMIT_KEY, DEFAULT_PLAYED_LIMIT)

  fun setPlayedLimit(bytes: Long) {
    prefs.edit().putLong(PLAYED_LIMIT_KEY, bytes.coerceAtLeast(MIN_LIMIT)).apply()
    store.prunePlayed(playedLimit())
  }

  fun setLimit(bytes: Long) {
    prefs.edit().putLong(LIMIT_KEY, bytes.coerceAtLeast(MIN_LIMIT)).apply()
    store.prune(sessions::holds)
  }

  /** The provider's address for `origin`'s copy. The name is all it carries: the sign-in stays in this process. */
  fun uriOf(origin: CopyOrigin): String = "content://$authority/copy/${sessions.register(origin)}/copy.mp4"

  /** Gets the start of `origin`'s copy onto the phone, for a video that may be opened next. */
  fun warm(origin: CopyOrigin) {
    sessions.session(sessions.register(origin))?.warm(WARM_PIECES)
  }

  /** Keys being cached whole now; one taken out stops. */
  private val caching = ConcurrentHashMap.newKeySet<String>()

  /** Fetches all of `origin`'s copy and holds on to it. False when it was cancelled, or is being fetched already. */
  fun cache(origin: CopyOrigin, progress: (Long, Long) -> Unit): Boolean {
    val session = sessions.session(sessions.register(origin)) ?: return false
    if (!caching.add(origin.key)) return false
    // Kept on purpose beats kept because it was played: that one stops, and what it fetched is used.
    keepingPlayed.remove(origin.key)
    try {
      session.cache({ origin.key in caching }, progress)
      return origin.key in caching
    } finally {
      caching.remove(origin.key)
    }
  }

  fun cancelCache(key: String) {
    caching.remove(key)
  }

  /** Keys being kept whole because they were played; one taken out stops. */
  private val keepingPlayed = ConcurrentHashMap.newKeySet<String>()

  /**
   * Fetches the rest of `origin`'s copy, which was played, and keeps it under the played copies' own limit. True once it
   * is kept so; false when it is cached on purpose, being cached on purpose or kept already, too big for that limit, or
   * stopped. One cached on purpose is left as it is. With `unmeteredOnly` it stops as soon as the phone is on a metered
   * network, such as mobile data.
   */
  fun keepPlayed(origin: CopyOrigin, unmeteredOnly: Boolean): Boolean {
    val session = sessions.session(sessions.register(origin)) ?: return false
    if (origin.key in caching || !keepingPlayed.add(origin.key)) return false
    try {
      val networkOk = { !unmeteredOnly || connectivity?.isActiveNetworkMetered == false }
      if (!networkOk()) return false
      return session.keepPlayed({ origin.key in keepingPlayed && origin.key !in caching && networkOk() }, playedLimit())
    } finally {
      keepingPlayed.remove(origin.key)
    }
  }

  /** Stops every copy being kept as played, for when the person turns that off. What came goes back among the others. */
  fun stopKeepingPlayed() {
    keepingPlayed.clear()
  }

  /** The keys of the copies kept whole because they were played. */
  fun playedKeys(): List<String> =
    store.playedKeys().filter { key -> store.identityOf(key)?.let { store.complete(key, it, CopySession.PIECE_BYTES) } == true }

  /** For the played copies' own Clear: the others stay. */
  fun emptyPlayed() {
    keepingPlayed.clear()
    exports.cancel()
    store.dropPlayed()
  }

  /** The version of `key`'s copy when it is kept whole because it was played. */
  fun playedIdentity(key: String): CopyIdentity? =
    store.identityOf(key)?.takeIf { store.played(key) && store.complete(key, it, CopySession.PIECE_BYTES) }

  /** Smooth copies this phone makes of the videos it smooths itself. */
  val exports: PhoneExports by lazy { PhoneExports(context, this) }

  /**
   * Takes in a smooth copy this phone made, as `key`'s copy among the played ones, which are then trimmed to their limit.
   * False when `key` is cached on purpose, which stays as it is, or the played ones were cleared meanwhile.
   */
  fun adoptPhone(key: String, file: File): Boolean {
    if (!store.adopt(key, file, "$PHONE_TAG${System.currentTimeMillis()}", CopySession.PIECE_BYTES)) return false
    store.prunePlayed(playedLimit(), spare = key)
    return true
  }

  /** The version of `key`'s copy when it is here whole by choice, and so needs no PC. */
  fun cachedIdentity(key: String): CopyIdentity? =
    store.identityOf(key)?.takeIf { store.pinned(key) && store.complete(key, it, CopySession.PIECE_BYTES) }

  fun cachedKeys(): List<String> = store.pinnedKeys().filter { cachedIdentity(it) != null }

  fun drop(key: String) {
    caching.remove(key)
    keepingPlayed.remove(key)
    store.drop(key)
  }

  /** Writes a copy held whole, cached on purpose or kept as played, as one video file. False when it isn't here whole. */
  fun export(key: String, target: File): Boolean {
    val identity = cachedIdentity(key) ?: playedIdentity(key) ?: return false
    store.export(key, identity, CopySession.PIECE_BYTES, target)
    return true
  }

  /**
   * For Clear, also while a copy plays: its session stays, and gets the pieces it needs again. The copies kept because
   * they were played have a Clear of their own and stay.
   */
  fun empty() {
    caching.clear()
    store.clear(keepPlayed = true)
  }

  /** For unpairing: nothing of the PC may stay. */
  fun clear() {
    caching.clear()
    keepingPlayed.clear()
    exports.cancel()
    sessions.clear()
    store.clear()
  }

  companion object {
    private const val PREFS = "grabberx-smooth-copies"
    private const val LIMIT_KEY = "limit"
    const val DEFAULT_LIMIT = 1024L * 1024 * 1024
    private const val PLAYED_LIMIT_KEY = "playedLimit"
    const val DEFAULT_PLAYED_LIMIT = 2048L * 1024 * 1024
    private const val MIN_LIMIT = 256L * 1024 * 1024
    /** 8 MB: a couple of seconds of even a heavy copy, enough for the player's start. */
    private const val WARM_PIECES = 2
    /** How a copy this phone made names its version, so it is never taken for one of the PC's. */
    private const val PHONE_TAG = "phone-"

    @Volatile
    private var one: Copies? = null

    fun of(context: Context): Copies = one ?: synchronized(this) { one ?: Copies(context.applicationContext).also { one = it } }
  }
}

/**
 * Lets the app's video player open one of the PC's saved smooth copies as if it were on the phone, at
 * `content://<app>.smoothcopy/copy/<name>/copy.mp4`. Whatever it reads is kept, and read well ahead of the picture
 * (`CopySession`). Not exported: no other app can open it.
 */
class CopyProvider : ContentProvider() {
  override fun onCreate() = true

  override fun getType(uri: Uri): String = "video/mp4"

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    if (mode != "r") throw FileNotFoundException("A smooth copy is only read.")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) throw FileNotFoundException("Needs Android 8.")
    val context = context ?: throw FileNotFoundException("No context")
    val session = uri.pathSegments.getOrNull(1)?.let { Copies.of(context).sessions.session(it) }
      ?: throw FileNotFoundException("That copy isn't being played.")
    try {
      session.open()
    } catch (error: IOException) {
      Log.w(TAG, "A smooth copy couldn't be opened: ${error.javaClass.simpleName}")
      throw FileNotFoundException(error.message)
    }
    // A thread of its own, as a read may wait for the PC and one video must not hold up another.
    val thread = HandlerThread("grabberx-copy").apply { start() }
    try {
      return context.getSystemService(StorageManager::class.java)
        .openProxyFileDescriptor(ParcelFileDescriptor.MODE_READ_ONLY, Served(session, thread), Handler(thread.looper))
    } catch (error: Exception) {
      thread.quitSafely()
      session.release()
      throw FileNotFoundException(error.message)
    }
  }

  private class Served(private val session: CopySession, private val thread: HandlerThread) : ProxyFileDescriptorCallback() {
    override fun onGetSize(): Long = session.size

    override fun onRead(offset: Long, size: Int, data: ByteArray): Int = try {
      session.read(offset, size, data)
    } catch (error: Exception) {
      Log.w(TAG, "A smooth copy couldn't be read: ${error.javaClass.simpleName}")
      throw ErrnoException("read", OsConstants.EIO)
    }

    override fun onRelease() {
      session.release()
      thread.quitSafely()
    }
  }

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()

  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()

  private companion object {
    const val TAG = "GrabberxCopy"
  }
}
