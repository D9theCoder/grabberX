package expo.modules.grabberxdownloads

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Matrix
import android.media.ExifInterface
import android.media.MediaMetadataRetriever
import java.io.File

/** What the library shows of a file without opening it: its size, a small picture of it, and how long a video is. */
class MediaInfo(val width: Int?, val height: Int?, val seconds: Double?) {
  companion object {
    /** The PC's own grid thumbnails are 480 px; phones show two across. */
    private const val THUMB_PX = 640
    /** A very long strip keeps a thumbnail no longer than this, and JPEG can't go past 65535 at all. */
    private const val THUMB_LONGEST_PX = 2560
    /** About 64 MB as ARGB: a picture is decoded no bigger, however tall or wide it is. */
    private const val DECODE_PIXELS = 16L * 1024 * 1024
    /** As `mediaKindOf` on the PC, which takes no other file. */
    private val VIDEO = setOf("mp4", "webm", "mov", "m4v")
    private val IMAGE = setOf("jpg", "jpeg", "png", "webp", "gif")

    private fun isVideo(file: File) = file.extension.lowercase() in VIDEO
    fun isMedia(file: File) = isVideo(file) || file.extension.lowercase() in IMAGE

    // Throwable, not Exception: running out of memory on a huge picture would otherwise end the whole app, and the
    // same file would be read again when the download goes on.
    fun read(file: File, thumb: File): MediaInfo = try {
      if (isVideo(file)) video(file, thumb) else image(file, thumb)
    } catch (error: Throwable) {
      if (thumb.exists() && thumb.length() == 0L) thumb.delete()
      MediaInfo(null, null, null)
    }

    private fun image(file: File, thumb: File): MediaInfo {
      val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeFile(file.path, options)
      val (width, height) = options.outWidth to options.outHeight
      if (width <= 0) return MediaInfo(null, null, null)
      options.inJustDecodeBounds = false
      options.inSampleSize = 1
      while (minOf(width, height) / (options.inSampleSize * 2) >= THUMB_PX) options.inSampleSize *= 2
      // A long strip has a short side that asks for no shrinking at all, so its whole size counts too.
      while (width.toLong() / options.inSampleSize * (height.toLong() / options.inSampleSize) > DECODE_PIXELS) options.inSampleSize *= 2
      val picture = BitmapFactory.decodeFile(file.path, options) ?: return MediaInfo(null, null, null)
      val turned = runCatching { ExifInterface(file.path).getAttributeInt(ExifInterface.TAG_ORIENTATION, 1) }.getOrDefault(1)
      val degrees = when (turned) {
        3 -> 180f
        6 -> 90f
        8 -> 270f
        else -> 0f
      }
      save(picture, degrees, thumb)
      return if (degrees % 180 == 0f) MediaInfo(width, height, null) else MediaInfo(height, width, null)
    }

    private fun video(file: File, thumb: File): MediaInfo {
      val reader = MediaMetadataRetriever()
      try {
        reader.setDataSource(file.path)
        fun number(key: Int) = reader.extractMetadata(key)?.toIntOrNull()
        val width = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH)
        val height = number(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
        val sideways = (number(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) ?: 0) % 180 != 0
        val rawMs = reader.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
        val seconds = rawMs?.takeIf { it > 0L }?.let { it / 1000.0 }
        // The frame comes turned the right way already; keep dimensions and duration even if frame capture fails.
        runCatching {
          val frame = reader.getFrameAtTime(0)
          if (frame != null) save(frame, 0f, thumb)
        }.onFailure {
          if (thumb.exists() && thumb.length() == 0L) thumb.delete()
        }
        return if (sideways) MediaInfo(height, width, seconds) else MediaInfo(width, height, seconds)
      } finally {
        reader.release()
      }
    }

    /** The shorter side is what a square tile shows, so that is the one kept sharp, within a longest side. */
    private fun save(picture: Bitmap, degrees: Float, thumb: File) {
      val scale = minOf(
        1f,
        THUMB_PX.toFloat() / minOf(picture.width, picture.height),
        THUMB_LONGEST_PX.toFloat() / maxOf(picture.width, picture.height),
      )
      val change = Matrix().apply {
        postScale(scale, scale)
        postRotate(degrees)
      }
      val small = Bitmap.createBitmap(picture, 0, 0, picture.width, picture.height, change, true)
      val written = thumb.outputStream().use { small.compress(Bitmap.CompressFormat.JPEG, 85, it) }
      // An empty file would be listed as a thumbnail.
      if (!written) thumb.delete()
    }
  }
}
