package expo.modules.grabberxsmooth

import android.content.Context
import android.net.Uri
import java.io.File
import java.io.IOException
import java.io.InputStream

/**
 * LSFG shaders made on this phone from a Lossless.dll the user chose, apart from the ones the PC sends. They lie where only
 * this app can read them and no backup takes them. Of the library itself nothing stays.
 */
internal class LsfgImports(private val folder: File, private val library: File, private val natives: Natives = Natives) {
  /** What the native library does, which a test on a PC stands in for. */
  interface Natives {
    fun translate(library: String, folder: String): String
    fun isWhole(path: String): Boolean

    companion object : Natives {
      override fun translate(library: String, folder: String) = LsfgNative.importShaders(library, folder)
      override fun isWhole(path: String) = LsfgNative.isWhole(path)
    }
  }

  private var checked: List<String>? = null

  /** The files of shaders here that are whole. A damaged one is deleted: it can only be made again. */
  @Synchronized
  fun paths(): List<String> = checked ?: look().also { checked = it }

  private fun look(): List<String> {
    // Left behind when the app was ended while it was read.
    library.delete()
    val (whole, damaged) = folder.listFiles().orEmpty().filter { it.isFile }.partition { it.extension == "bin" && natives.isWhole(it.path) }
    for (file in damaged) file.delete()
    return whole.map { it.path }.sorted()
  }

  /** Makes the shaders of the library that `open` gives, in place of the ones here, which stay when it fails. */
  @Synchronized
  fun import(open: () -> InputStream?): List<String> {
    try {
      (open() ?: throw IOException("The file couldn't be opened.")).use { from ->
        library.outputStream().use { to ->
          val buffer = ByteArray(1 shl 16)
          var size = 0L
          while (true) {
            val count = from.read(buffer)
            if (count < 0) break
            size += count
            if (size > MAX_BYTES) throw IOException("This file is too big to be Lossless.dll.")
            to.write(buffer, 0, count)
          }
        }
      }
      natives.translate(library.path, folder.path)
    } finally {
      library.delete()
    }
    checked = null
    return paths()
  }

  @Synchronized
  fun remove() {
    folder.deleteRecursively()
    checked = null
  }

  @Synchronized
  fun bytes(): Long = paths().sumOf { File(it).length() }

  companion object {
    /** Many times what the library has ever been. */
    const val MAX_BYTES = 128L shl 20

    @Volatile private var shared: LsfgImports? = null

    fun of(context: Context): LsfgImports = shared ?: synchronized(this) {
      shared ?: LsfgImports(File(context.noBackupFilesDir, "lsfg"), File(context.noBackupFilesDir, "lsfg-import.dll")).also { shared = it }
    }

    fun import(context: Context, uri: String): List<String> = of(context).import { context.contentResolver.openInputStream(Uri.parse(uri)) }
  }
}
