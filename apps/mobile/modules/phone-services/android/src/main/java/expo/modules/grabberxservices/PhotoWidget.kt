package expo.modules.grabberxservices

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.SystemClock
import android.util.Log
import android.view.View
import android.widget.RemoteViews
import java.io.File
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

/** The home screen widget: a random photo, or the latest downloads, from all accounts or one. */
class PhotoWidget : AppWidgetProvider() {
  override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
    // Decoding and the PC take longer than a broadcast may; goAsync gives it up to ten seconds.
    val pending = goAsync()
    Thread {
      try {
        PhotoWidgetRenderer.render(context.applicationContext, manager, ids)
      } catch (error: Exception) {
        Log.w(ServicePrefs.TAG, "Could not draw the widget.", error)
      } finally {
        pending.finish()
      }
    }.start()
  }
}

/**
 * Draws the widget from `widget.json`, which the app writes whenever its library or the widget's choices change: the
 * pictures to choose from, each with its copy on the phone if there is one, its address on the PC and the one on Google Drive.
 */
object PhotoWidgetRenderer {
  const val DATA_FILE = "widget.json"
  private const val PHOTO_PX = 720
  private const val CELL_PX = 360
  private const val TIMEOUT_MS = 3000
  /** A broadcast has ten seconds in all, and Google Drive may answer slowly. */
  private const val DRIVE_UNTIL_MS = 6000L
  private const val DRIVE_MISSES = 2
  private val CELLS = intArrayOf(R.id.grabberx_widget_cell1, R.id.grabberx_widget_cell2, R.id.grabberx_widget_cell3, R.id.grabberx_widget_cell4)

  private data class Item(val local: String?, val remote: String?, val drive: String?, val account: String)

  fun ids(context: Context): IntArray =
    AppWidgetManager.getInstance(context).getAppWidgetIds(ComponentName(context, PhotoWidget::class.java))

  /** Draws every widget again, off the calling thread. */
  fun refreshAll(context: Context) {
    val app = context.applicationContext
    val ids = ids(app)
    if (ids.isEmpty()) return
    Thread {
      try {
        render(app, AppWidgetManager.getInstance(app), ids)
      } catch (error: Exception) {
        Log.w(ServicePrefs.TAG, "Could not draw the widget.", error)
      }
    }.start()
  }

  fun render(context: Context, manager: AppWidgetManager, ids: IntArray) {
    val data = try {
      JSONObject(File(context.filesDir, DATA_FILE).readText())
    } catch (error: Exception) {
      null
    }
    val items = data?.optJSONArray("items")?.let { array ->
      (0 until array.length()).mapNotNull { index ->
        val item = array.optJSONObject(index) ?: return@mapNotNull null
        Item(item.text("local"), item.text("remote"), item.text("drive"), item.optString("account"))
      }
    }.orEmpty()
    val latest = data?.optString("mode") == "latest"
    val title = data?.optString("title").orEmpty()
    val session = ServicePrefs(context).session()
    // One failed request means the PC isn't there; the rest come from the phone or not at all.
    var pcThere = true
    var driveMisses = 0
    val startedAt = SystemClock.elapsedRealtime()
    fun fromPc(item: Item, px: Int): Bitmap? {
      if (!pcThere || session == null) return null
      val remote = item.remote ?: return null
      // The session goes only to the PC it belongs to.
      if (!remote.startsWith("${session.baseUrl}/")) return null
      return try {
        fetch(remote, session.token)?.let { decode(it, px) }
      } catch (error: IOException) {
        pcThere = false
        null
      }
    }
    fun fromDrive(item: Item, px: Int): Bitmap? {
      if (driveMisses >= DRIVE_MISSES || SystemClock.elapsedRealtime() - startedAt > DRIVE_UNTIL_MS) return null
      val address = Uri.parse(item.drive ?: return null)
      // Only this app's own provider, which reads and opens the encrypted pictures.
      if (address.scheme != "content" || address.authority != "${context.packageName}.drive") return null
      return try {
        context.contentResolver.openInputStream(address)?.use { it.readBytes() }?.let { decode(it, px) }
      } catch (error: Exception) {
        driveMisses += 1
        null
      }
    }
    fun load(item: Item, px: Int): Bitmap? {
      item.local?.let { uri -> decodeLocal(context, uri, px)?.let { return it } }
      return fromPc(item, px) ?: fromDrive(item, px)
    }

    val views = RemoteViews(context.packageName, R.layout.grabberx_widget)
    if (latest) {
      val shown = mutableListOf<Item>()
      val pictures = mutableListOf<Bitmap>()
      for (item in items) {
        if (pictures.size == CELLS.size) break
        load(item, CELL_PX)?.let {
          pictures.add(it)
          shown.add(item)
        }
      }
      CELLS.forEachIndexed { index, cell ->
        val picture = pictures.getOrNull(index)
        if (picture != null) views.setImageViewBitmap(cell, picture) else views.setImageViewResource(cell, android.R.color.transparent)
      }
      views.setViewVisibility(R.id.grabberx_widget_photo, View.GONE)
      views.setViewVisibility(R.id.grabberx_widget_grid, if (pictures.isEmpty()) View.GONE else View.VISIBLE)
      views.setTextViewText(R.id.grabberx_widget_caption, title.ifEmpty { "Latest downloads" })
      finish(context, views, pictures.isNotEmpty(), items.isNotEmpty(), shown.map { it.account }.distinct().singleOrNull())
    } else {
      var picture: Bitmap? = null
      var shown: Item? = null
      // A few tries, in case a picked file has gone or can't be read.
      for (item in items.shuffled().take(4)) {
        picture = load(item, PHOTO_PX)
        if (picture != null) {
          shown = item
          break
        }
      }
      views.setViewVisibility(R.id.grabberx_widget_grid, View.GONE)
      views.setViewVisibility(R.id.grabberx_widget_photo, if (picture == null) View.GONE else View.VISIBLE)
      if (picture != null) views.setImageViewBitmap(R.id.grabberx_widget_photo, picture)
      views.setTextViewText(R.id.grabberx_widget_caption, shown?.account.orEmpty())
      finish(context, views, picture != null, items.isNotEmpty(), shown?.account)
    }
    for (id in ids) manager.updateAppWidget(id, views)
  }

  private fun finish(context: Context, views: RemoteViews, drew: Boolean, hadItems: Boolean, account: String?) {
    views.setViewVisibility(R.id.grabberx_widget_caption, if (drew) View.VISIBLE else View.GONE)
    views.setViewVisibility(R.id.grabberx_widget_empty, if (drew) View.GONE else View.VISIBLE)
    views.setTextViewText(
      R.id.grabberx_widget_empty,
      if (hadItems) "Can't reach your PC or Google Drive, and none of these pictures is saved on this phone." else "Open grabberX to fill this widget.",
    )
    // A tap opens the album the pictures came from, or the app.
    val link = account?.let { "grabberx://account/${Uri.encode(it)}" }
    val intent = if (link != null) {
      Intent(Intent.ACTION_VIEW, Uri.parse(link)).setPackage(context.packageName)
    } else {
      context.packageManager.getLaunchIntentForPackage(context.packageName) ?: Intent()
    }
    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    val pending = android.app.PendingIntent.getActivity(
      context,
      link.hashCode(),
      intent,
      android.app.PendingIntent.FLAG_IMMUTABLE or android.app.PendingIntent.FLAG_UPDATE_CURRENT,
    )
    views.setOnClickPendingIntent(R.id.grabberx_widget_root, pending)
  }

  /** JSON's null reads as the word "null" otherwise. */
  private fun JSONObject.text(name: String): String? = if (isNull(name)) null else optString(name).ifEmpty { null }

  /** Only a file in the app's own storage, which is where offline copies and thumbnails are kept. */
  private fun decodeLocal(context: Context, uri: String, px: Int): Bitmap? {
    val path = Uri.parse(uri).path ?: return null
    val file = File(path)
    val home = context.filesDir.canonicalPath
    if (!file.canonicalPath.startsWith("$home/") || !file.isFile) return null
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeFile(file.path, bounds)
    if (bounds.outWidth <= 0) return null
    return fit(BitmapFactory.decodeFile(file.path, BitmapFactory.Options().apply { inSampleSize = sampleSize(bounds, px) }), px)
  }

  private fun decode(bytes: ByteArray, px: Int): Bitmap? {
    val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
    BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
    if (bounds.outWidth <= 0) return null
    return fit(BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sampleSize(bounds, px) }), px)
  }

  /**
   * Down to `px` on its shorter side. A widget's pictures all travel to the home screen in one parcel, which Android
   * caps, so a tall panorama mustn't keep its full length.
   */
  private fun fit(bitmap: Bitmap?, px: Int): Bitmap? {
    if (bitmap == null) return null
    val shorter = minOf(bitmap.width, bitmap.height)
    if (shorter <= px) return bitmap
    val scale = px.toFloat() / shorter
    val width = minOf((bitmap.width * scale).toInt(), px * 2).coerceAtLeast(1)
    val height = minOf((bitmap.height * scale).toInt(), px * 2).coerceAtLeast(1)
    return Bitmap.createScaledBitmap(bitmap, width, height, true).also { if (it !== bitmap) bitmap.recycle() }
  }

  /** The largest power of two that keeps the shorter side at `px` or more, so the widget gets no more than it shows. */
  private fun sampleSize(bounds: BitmapFactory.Options, px: Int): Int {
    var size = 1
    while (minOf(bounds.outWidth, bounds.outHeight) / (size * 2) >= px) size *= 2
    return size
  }

  /** Null when the PC answered without the picture (a video it has no poster of yet); throws when it isn't there. */
  private fun fetch(url: String, token: String): ByteArray? {
    val connection = URL(url).openConnection() as HttpURLConnection
    try {
      connection.connectTimeout = TIMEOUT_MS
      connection.readTimeout = TIMEOUT_MS
      connection.instanceFollowRedirects = false
      connection.setRequestProperty("Cookie", "gather_m=$token")
      return if (connection.responseCode != 200) null else connection.inputStream.use { it.readBytes() }
    } finally {
      connection.disconnect()
    }
  }
}
