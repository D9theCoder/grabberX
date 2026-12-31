package expo.modules.grabberxdownloads

import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class CheckTest {
  @get:Rule val temp = TemporaryFolder()

  private val argv = listOf("-d", "/library", "--download-archive", "/archives/alice.sqlite3", "-o", "a=b", "https://x.com/alice/media")

  private fun item(folder: String, site: String = "x", stories: List<Boolean> = listOf(false), id: String? = null) = JSONObject()
    .put("folder", folder)
    .put("site", site)
    .put("stamp", "s")
    .put("spec", JSONObject().put("site", site).put("account", folder).apply { id?.let { put("accountId", it) } })
    .put("stories", JSONArray(stories))
    .put("steps", JSONArray(stories.map { JSONArray(argv.dropLast(1) + "https://x.com/$folder/media") }))

  private fun plan(vararg items: JSONObject, rows: List<JSONObject> = emptyList(), checked: Int = 0) =
    JSONObject().put("items", JSONArray(items.toList())).put("rows", JSONArray(rows)).put("checked", checked)

  private fun row(folder: String) = JSONObject().put("folder", folder).put("stamp", "s").put("outcome", JSONObject().put("state", "unknown"))
  private fun rows(book: CheckBook) = book.json()!!.getJSONArray("rows").objects().map { it.getString("folder") }

  /** gallery-dl in one line of code each: what it says, and how it ends. */
  private fun check(item: JSONObject, seen: MutableList<List<String>> = mutableListOf(), run: (List<String>, LineSink) -> Int): Pair<AccountCheck, JSONObject?> {
    val check = AccountCheck(item, temp.root, { argv, sink -> seen.add(argv); run(argv, sink) }, {}, { it.dropLast(1) + "page:${it.last()}" })
    return check to check.ask()
  }

  @Test fun `an account's own archive and folder are never in what gallery-dl gets`() {
    val seen = mutableListOf<List<String>>()
    check(item("alice", stories = listOf(false, true)), seen) { _, _ -> 0 }
    assertEquals(2, seen.size)
    for (own in seen) {
      assertEquals("--no-download", own[own.size - 2])
      assertFalse(own.any { it.startsWith("/library") || it.startsWith("/archives") })
      assertEquals(File(temp.root, "archive.sqlite3").path, own[own.indexOf("--download-archive") + 1])
    }
    assertThrows(IllegalArgumentException::class.java) { AccountCheck.checkArgv(listOf("-d", "/library", "https://x.com/a"), File("a"), File("b")) }
    assertThrows(IllegalArgumentException::class.java) { AccountCheck.checkArgv(listOf("--download-archive", "/a", "https://x.com/a"), File("a"), File("b")) }
  }

  @Test fun `only files that aren't here yet are counted, and counting ends at the cap`() {
    val (_, few) = check(item("alice")) { _, sink ->
      sink.onLine("stdout", "/tmp/1.jpg")
      sink.onLine("stdout", "# /tmp/2.jpg")
      sink.onLine("event", """{"t":"entry","key":"k","path":"/tmp/1.jpg"}""")
      0
    }
    assertEquals(1, few!!.getInt("found"))
    assertFalse(few.getBoolean("full"))
    val (check, many) = check(item("alice", stories = listOf(false, false))) { _, sink ->
      repeat(130) { sink.onLine("stdout", "/tmp/$it.jpg") }
      Engine.STOPPED
    }
    assertEquals(AccountCheck.Cut.FULL, check.cut)
    assertEquals(AccountCheck.CAP, many!!.getInt("found"))
    assertTrue(many.getBoolean("full"))
    assertFalse(many.getBoolean("failed"))
  }

  @Test fun `a site that asks for a pause ends it at once, and says for how long`() {
    val (check, facts) = check(item("alice", stories = listOf(false, false))) { _, sink ->
      sink.onLine("event", """{"t":"wait","seconds":120}""")
      Engine.STOPPED
    }
    assertTrue(facts!!.getBoolean("limited"))
    assertEquals(120_000L, check.limitedForMs)
  }

  @Test fun `an account that was put off has no answer`() {
    lateinit var check: AccountCheck
    check = AccountCheck(item("alice"), temp.root, { _, _ -> check.end(AccountCheck.Cut.PUT_OFF); Engine.STOPPED }, {}, { it })
    assertNull(check.ask())
  }

  @Test fun `stories that can't be read keep nothing from the posts, but alone they fail`() {
    val broken = { argv: List<String>, sink: LineSink -> if (argv.isEmpty()) 0 else { sink.onLine("stderr", "[instagram][error] login required"); 1 } }
    val stories = check(item("alice", stories = listOf(true)), run = broken).second!!
    assertTrue(stories.getBoolean("failed"))
    var step = 0
    val both = check(item("alice", stories = listOf(false, true))) { argv, sink -> if (step++ == 0) 0 else broken(argv, sink) }.second!!
    assertFalse(both.getBoolean("failed"))
  }

  @Test fun `a new username is asked for by its number once, and an unknown site's page is read once`() {
    val seen = mutableListOf<List<String>>()
    val renamed = check(item("alice", id = "7"), seen) { argv, sink ->
      if (argv.last().contains("id:7")) 0 else { sink.onLine("stderr", "[twitter][error] NotFoundError: Requested user could not be found"); 1 }
    }.second!!
    assertEquals(listOf("https://x.com/alice/media", "https://x.com/id:7/media"), seen.map { it.last() })
    assertFalse(renamed.getBoolean("failed"))

    seen.clear()
    val page = check(item("site", "url"), seen) { _, _ -> Engine.UNSUPPORTED }.second!!
    assertEquals(2, seen.size)
    assertTrue(seen.last().last().startsWith("page:"))
    assertTrue(page.getBoolean("failed"))
  }

  @Test fun `a check goes on after the app was closed, with the account that was being asked still in line`() {
    val file = File(temp.root, "check.json")
    val first = CheckBook(file).apply { begin(plan(item("alice"), item("bob")), 1000) }
    first.note(first.next(1000)!!, JSONObject().put("found", 2), 1500)
    assertEquals("bob", first.next(1600)!!.getString("folder"))

    val again = CheckBook(file)
    assertTrue(again.hasWork(2000))
    val bob = again.next(2000)!!
    assertEquals("bob", bob.getString("folder"))
    again.note(bob, JSONObject().put("found", 0), 3000)
    val state = CheckBook(file).json()!!
    assertEquals("done", state.getString("status"))
    assertEquals(3000L, state.getLong("at"))
    assertFalse(state.getBoolean("cancelled"))
    assertEquals(listOf("alice", "bob"), rows(again))
  }

  @Test fun `one that was cut off too long ago is over, and a damaged file is no check`() {
    val file = File(temp.root, "check.json")
    CheckBook(file).begin(plan(item("alice")), 1000)
    val late = CheckBook(file)
    assertFalse(late.hasWork(1001 + CheckBook.RESUME_WITHIN_MS))
    assertTrue(late.json()!!.getBoolean("cancelled"))
    file.writeText("{")
    assertNull(CheckBook(file).json())
  }

  @Test fun `other sites are asked while one is on hold, and it is given up after three times`() {
    val book = CheckBook(File(temp.root, "check.json"))
    book.begin(plan(item("a"), item("b"), item("c", "instagram")), 0)
    book.limited("x", 60_000, 0)
    val other = book.next(1)!!
    assertEquals("c", other.getString("folder"))
    book.note(other, JSONObject().put("found", 0), 2)
    assertNull(book.next(3))
    assertEquals("x", book.json()!!.getJSONObject("waiting").getString("site"))
    assertEquals("a", book.next(60_000)!!.getString("folder"))
    book.limited("x", Long.MAX_VALUE, 60_000)
    assertEquals("a", book.next(60_000 + CheckBook.LONGEST_HOLD_MS)!!.getString("folder"))
    book.limited("x", 0, 60_000)
    val state = book.json()!!
    assertEquals("done", state.getString("status"))
    assertEquals(3, state.getInt("checked"))
    assertEquals(setOf("a", "b", "c"), rows(book).toSet())
  }

  @Test fun `an answer replaces the account's old one, and one that comes after Stop is left out`() {
    val book = CheckBook(File(temp.root, "check.json"))
    book.begin(plan(item("alice"), item("bob"), rows = listOf(row("Alice"), row("bob"), row("carol")), checked = 1), 0)
    assertEquals(3, book.json()!!.getInt("total"))
    book.note(book.next(0)!!, JSONObject().put("found", 1), 1)
    assertEquals(listOf("bob", "carol", "alice"), rows(book))
    val bob = book.next(1)!!
    book.stop(2)
    book.note(bob, JSONObject().put("found", 1), 3)
    val state = book.json()!!
    assertTrue(state.getBoolean("cancelled"))
    assertEquals(2, state.getInt("checked"))
    assertEquals(listOf("bob", "carol", "alice"), rows(book))
  }

  @Test fun `an update of an account drops what was found for it, whatever the case of its name`() {
    val book = CheckBook(File(temp.root, "check.json"))
    book.begin(plan(rows = listOf(row("alice"), row("bob")), checked = 2), 0)
    assertEquals("done", book.json()!!.getString("status"))
    book.drop("ALICE")
    assertEquals(listOf("bob"), rows(CheckBook(File(temp.root, "check.json"))))
  }
}
