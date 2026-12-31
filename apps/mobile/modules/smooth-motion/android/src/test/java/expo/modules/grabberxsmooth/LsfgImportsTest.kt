package expo.modules.grabberxsmooth

import java.io.File
import java.io.IOException
import java.io.InputStream
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

/** Shaders made on the phone. What makes them is tested in scripts/lsfg/src/import.rs. */
class LsfgImportsTest {
  @get:Rule val temporary = TemporaryFolder()

  private val folder by lazy { File(temporary.root, "lsfg") }
  private val library by lazy { File(temporary.root, "lsfg-import.dll") }
  private var looks = 0

  /** Takes a "library" for good when it starts with an M, and a bundle when it starts with an L. */
  private val natives = object : LsfgImports.Natives {
    override fun translate(library: String, folder: String): String {
      val text = File(library).readText()
      check(text.startsWith("M")) { "no library" }
      File(folder).deleteRecursively()
      File(folder).mkdirs()
      File(folder, "$text.bin").writeText("L")
      return "$text.bin"
    }

    override fun isWhole(path: String): Boolean {
      looks++
      return File(path).readText().startsWith("L")
    }
  }

  private fun imports() = LsfgImports(folder, library, natives)
  private fun names(paths: List<String>) = paths.map { File(it).name }

  @Test
  fun theLibraryItselfNeverStays() {
    val imports = imports()
    assertEquals(listOf("M1.bin"), names(imports.import { "M1".byteInputStream() }))
    assertFalse(library.exists())
    val broken = object : InputStream() {
      override fun read(): Int = throw IOException("gone")
    }
    for (open in listOf<() -> InputStream?>({ "other".byteInputStream() }, { null }, { broken })) {
      assertThrows(Exception::class.java) { imports.import(open) }
      assertFalse(library.exists())
      assertEquals(listOf("M1.bin"), names(imports.paths()))
    }
    library.writeText("left when the app was ended")
    imports().paths()
    assertFalse(library.exists())
  }

  @Test
  fun aFileFarTooBigIsNotReadToItsEnd() {
    var given = 0L
    val endless = object : InputStream() {
      override fun read(): Int = 0

      override fun read(into: ByteArray, from: Int, count: Int): Int = count.also { given += it }
    }
    assertThrows(IOException::class.java) { imports().import { endless } }
    assertTrue(given <= LsfgImports.MAX_BYTES + (1 shl 16))
    assertFalse(library.exists())
  }

  @Test
  fun aDamagedFileIsDeletedAndEachIsLookedAtOnce() {
    folder.mkdirs()
    File(folder, "a.bin").writeText("L")
    File(folder, "b.bin").writeText("?")
    File(folder, "c.part").writeText("L")
    val imports = imports()
    repeat(3) { assertEquals(listOf("a.bin"), names(imports.paths())) }
    assertEquals(2, looks)
    assertEquals(listOf("a.bin"), folder.list()!!.toList())
    assertEquals(1L, imports.bytes())
    imports.remove()
    assertEquals(emptyList<String>(), imports.paths())
  }
}
