package expo.modules.grabberxdownloads

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.media.ExifInterface
import android.media.MediaMetadataRetriever
import java.io.File

/** What the library shows of a file without opening it: its size on screen, and for a video its length and a still. */
class MediaInfo(val width: Int?, val height: Int?, val seconds: Double?) {
  companion object {
    private const val POSTER_PX = 720
    private val VIDEO = setOf("mp4", "webm", "mov", "m4v", "mkv")
    private val IMAGE = setOf("jpg", "jpeg", "png", "gif", "webp", "avif", "heic", "bmp")

    fun isMedia(file: File) = file.extension.lowercase() in VIDEO || file.extension.lowercase() in IMAGE

    fun read(file: File, poster: File): MediaInfo = try {
      if (file.extension.lowercase() in VIDEO) video(file, poster) else image(file)
    } catch (error: Exception) {
      MediaInfo(null, null, if (file.extension.lowercase() in VIDEO) 0.0 else null)
    }

    private fun image(file: File): MediaInfo {
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(file.path, bounds)
      if (bounds.outWidth <= 0) return MediaInfo(null, null, null)
      val turn = runCatching { ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1) }.getOrDefault(1)
      return if (turn in 5..8) MediaInfo(bounds.outHeight, bounds.outWidth, null) else MediaInfo(bounds.outWidth, bounds.outHeight, null)
    }

    private fun video(file: File, poster: File): MediaInfo {
      val reader = MediaMetadataRetriever()
      try {
        reader.setDataSource(file.path)
        fun number(key: Int) = reader.extractMetadata(key)?.toIntOrNull()
        val width = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
        val height = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
        val sideways = (number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) ?: 0) % 180 != 0
        val seconds = (number(MediaMetadataRetriever.METADATA_KEY_DURATION) ?: 0) / 1000.0
        reader.getFrameAtTime(0)?.let { frame ->
          val scale = minOf(1f, POSTER_PX.toFloat() / maxOf(frame.width, frame.height))
          val small = Bitmap.createScaledBitmap(frame, (frame.width * scale).toInt().coerceAtLeast(1), (frame.height * scale).toInt().coerceAtLeast(1), true)
          poster.outputStream().use { small.compress(Bitmap.CompressFormat.JPEG, 82, it) }
        }
        return if (sideways) MediaInfo(height, width, seconds) else MediaInfo(width, height, seconds)
      } finally {
        reader.release()
      }
    }
  }
}
