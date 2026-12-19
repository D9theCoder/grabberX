package expo.modules.grabberxdrive

import android.content.ContentProvider
import android.content.ContentValues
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
import android.webkit.MimeTypeMap
import java.io.FileNotFoundException
import java.util.concurrent.atomic.AtomicInteger

/**
 * The threads that answer reads of opened files. They are kept, as making one for every picture that scrolls into the
 * viewer costs more than reading a small one. A file gets the thread with the fewest open, as a read waits for Google.
 */
private object Readers {
  private class Reader(number: Int) {
    val handler = Handler(HandlerThread("grabberx-drive-$number").apply { start() }.looper)
    val open = AtomicInteger()
  }

  private val readers by lazy { List(8, ::Reader) }

  /** The thread to read on, and what to call once the file is closed. */
  fun take(): Pair<Handler, () -> Unit> {
    val reader = synchronized(this) { readers.minBy { it.open.get() }.also { it.open.incrementAndGet() } }
    return reader.handler to { reader.open.decrementAndGet() }
  }
}

/**
 * Lets the app's image and video players open a file on Google Drive as if it were on the phone, at
 * `content://<app>.drive/file/<id>/<name>?…` and its small picture at `/thumb/…`. They read any part they like, so a
 * video starts and seeks without being fetched whole, and what they read has been decrypted and checked. Not exported:
 * no other app can open it. A local web server would have been open to every app on the phone.
 */
class DriveProvider : ContentProvider() {
  override fun onCreate() = true

  override fun getType(uri: Uri): String? =
    if (uri.pathSegments.firstOrNull() == "thumb") "image/webp"
    else MimeTypeMap.getSingleton().getMimeTypeFromExtension(uri.lastPathSegment?.substringAfterLast('.', "")?.lowercase())

  override fun openFile(uri: Uri, mode: String): ParcelFileDescriptor {
    if (mode != "r") throw FileNotFoundException("Google Drive is only read.")
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) throw FileNotFoundException("Needs Android 8.")
    val context = context ?: throw FileNotFoundException("No context")
    try {
      val drive = Drive.of(context)
      if (uri.pathSegments[0] == "thumb") return ParcelFileDescriptor.open(drive.thumbnail(uri), ParcelFileDescriptor.MODE_READ_ONLY)
      val reader = drive.reader(uri)
      val (handler, letGo) = Readers.take()
      try {
        return context.getSystemService(StorageManager::class.java)
          .openProxyFileDescriptor(ParcelFileDescriptor.MODE_READ_ONLY, Served(reader, letGo), handler)
      } catch (error: Exception) {
        letGo()
        throw error
      }
    } catch (error: Exception) {
      Log.w(TAG, "A file on Google Drive couldn't be opened: ${error.javaClass.simpleName}")
      throw FileNotFoundException(error.message)
    }
  }

  private class Served(private val reader: DriveReader, private val letGo: () -> Unit) : ProxyFileDescriptorCallback() {
    override fun onGetSize(): Long = reader.size

    override fun onRead(offset: Long, size: Int, data: ByteArray): Int = try {
      reader.read(offset, size, data)
    } catch (error: Exception) {
      Log.w(TAG, "A file on Google Drive couldn't be read: ${error.javaClass.simpleName}")
      throw ErrnoException("read", OsConstants.EIO)
    }

    override fun onRelease() = letGo()
  }

  override fun query(uri: Uri, projection: Array<out String>?, selection: String?, selectionArgs: Array<out String>?, sortOrder: String?): Cursor? = null

  override fun insert(uri: Uri, values: ContentValues?): Uri? = throw UnsupportedOperationException()

  override fun delete(uri: Uri, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()

  override fun update(uri: Uri, values: ContentValues?, selection: String?, selectionArgs: Array<out String>?): Int = throw UnsupportedOperationException()
}
