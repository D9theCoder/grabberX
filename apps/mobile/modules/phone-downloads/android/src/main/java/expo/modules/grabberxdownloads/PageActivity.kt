package expo.modules.grabberxdownloads

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.TextUtils
import android.util.Log
import android.view.Gravity
import android.view.MotionEvent
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.webkit.JavaScriptReplyProxy
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import java.io.File
import java.util.Collections
import kotlin.concurrent.thread
import org.json.JSONArray
import org.json.JSONObject

/**
 * Opens a page a downloader gets nothing from, as electron/browse.cjs does on the PC (ADR-43). A site's check is passed by
 * the person who looks at it, never by us: the window keeps the name Android gives it, and only waits. Then it reads
 * the page and the ones after it into a file for grabberx_page.py, and closes. A page's player is started first, by a press
 * on it as a person would, since most ask for their video only then.
 */
class PageActivity : Activity() {
  private lateinit var web: WebView
  private lateinit var says: TextView
  private lateinit var start: String
  private lateinit var target: File
  private lateinit var script: String
  private val main = Handler(Looper.getMainLooper())
  private var done = false

  private val pages = JSONArray()
  private val visited = HashSet<String>()
  /** Streams the page plays. Noted on the browser's own thread. */
  private val streams: MutableSet<String> = Collections.synchronizedSet(LinkedHashSet())
  private var loaded = false
  private var failed = false
  /** How often in a row the page was no check: right after one, the next page may still be on its way. */
  private var calm = 0
  private var readUntil = 0L

  /** What a frame's player said last. `url` is the frame's own address, which its video is asked for with. */
  private class Player(val url: String, var list: String? = null, var file: String? = null, var seconds: Double = 0.0)
  private val frames = LinkedHashSet<JavaScriptReplyProxy>()
  private val players = LinkedHashMap<String, Player>()
  private var playing = false
  private var running = false
  private var presses = 0

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val address = intent.getStringExtra(URL)
    val file = intent.getStringExtra(FILE)
    if (address == null || file == null || !isWeb(Uri.parse(address))) {
      finish()
      return
    }
    start = address
    target = File(file)
    script = assets.open("page.js").use { String(it.readBytes(), Charsets.UTF_8) }

    val pad = (12 * resources.displayMetrics.density).toInt()
    says = TextView(this).apply {
      textSize = 14f
      maxLines = 2
      ellipsize = TextUtils.TruncateAt.END
      text = OPENING
    }
    val bar = LinearLayout(this).apply {
      gravity = Gravity.CENTER_VERTICAL
      setPadding(pad, pad / 2, pad / 2, pad / 2)
      addView(says, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      addView(Button(this@PageActivity, null, android.R.attr.borderlessButtonStyle).apply {
        text = "Cancel"
        isAllCaps = false
        setOnClickListener { finish() }
      })
    }
    web = WebView(this)
    val page = LinearLayout(this).apply {
      orientation = LinearLayout.VERTICAL
      addView(bar)
      addView(web, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
    }
    ViewCompat.setOnApplyWindowInsetsListener(page) { view, insets ->
      val edges = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.ime() or WindowInsetsCompat.Type.displayCutout())
      view.setPadding(edges.left, edges.top, edges.right, edges.bottom)
      WindowInsetsCompat.CONSUMED
    }
    setContentView(page)

    web.settings.apply {
      javaScriptEnabled = true
      domStorageEnabled = true
      allowFileAccess = false
      allowContentAccess = false
      mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
      mediaPlaybackRequiresUserGesture = false
    }
    if (WebViewFeature.isFeatureSupported(WebViewFeature.MUTE_AUDIO)) WebViewCompat.setAudioMuted(web, true)
    listenToFrames()
    CookieManager.getInstance().setAcceptCookie(true)
    web.webViewClient = Client()
    open(start)
    look()
  }

  /** Android runs a script only in the page itself. This one is in its frames too, and answers when it is asked. */
  private fun listenToFrames() {
    if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) || !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) return
    WebViewCompat.addWebMessageListener(web, "grabberxFrame", setOf("*")) { _, message, _, isMainFrame, frame ->
      if (isMainFrame) return@addWebMessageListener
      if (frames.size < MAX_FRAMES) frames.add(frame)
      val said = message.data.orEmpty()
      if (playing && said.startsWith("{")) runCatching { JSONObject(said) }.getOrNull()?.let(::note)
    }
    WebViewCompat.addDocumentStartJavaScript(
      web,
      """(() => {
        performance.setResourceTimingBufferSize(5000);
        const native = window.grabberxFrame;
        if (window === window.top || !native) return;
        $script
        native.onmessage = () => native.postMessage(JSON.stringify(grabberxPage("player")));
        native.postMessage("");
      })()""",
      setOf("*"),
    )
  }

  /** The page says these addresses itself, so each is checked like one it asks for. */
  private fun mayAsk(address: String): Boolean {
    val url = Uri.parse(address)
    return isWeb(url) && (url.host == Uri.parse(start).host || !isLocal(url.host.orEmpty()))
  }

  private fun note(said: JSONObject) {
    val url = said.optString("url")
    if (!mayAsk(url)) return
    val player = players.getOrPut(url) { Player(url) }
    if (said.optBoolean("playing")) running = true
    // The first list names the others, one for each quality.
    if (player.list == null && !said.isNull("list")) player.list = said.optString("list").takeIf(::mayAsk)
    val files = said.optJSONArray("files") ?: return
    for (index in 0 until files.length()) {
      val file = files.optJSONObject(index) ?: continue
      val seconds = file.optDouble("seconds", 0.0)
      if (seconds >= player.seconds && mayAsk(file.optString("url"))) {
        player.file = file.optString("url")
        player.seconds = seconds
      }
    }
  }

  private inner class Client : WebViewClient() {
    private val asked = Uri.parse(start).host

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
      // A press on a player can be taken by an advertisement that leads away.
      !isWeb(request.url) || (playing && request.isForMainFrame)

    // The page can't reach this phone, or anything on the network it is in.
    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
      val host = request.url.host
      if (host != null && host != asked && isLocal(host)) return WebResourceResponse("text/plain", "utf-8", null)
      if (STREAM.containsMatchIn(request.url.toString())) streams.add(request.url.toString())
      return null
    }

    override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
      loaded = false
      failed = false
      calm = 0
    }

    override fun onPageFinished(view: WebView, url: String?) {
      loaded = true
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
      if (request.isForMainFrame) failed = true
    }
  }

  private fun open(address: String) {
    visited.add(address)
    loaded = false
    calm = 0
    streams.clear()
    frames.clear()
    players.clear()
    presses = 0
    web.loadUrl(address)
  }

  private fun ask(want: String, then: (String) -> Unit) {
    if (isFinishing || isDestroyed) return
    web.evaluateJavascript("(() => { $script\nreturn grabberxPage(\"$want\"); })()") { answer ->
      if (!isFinishing && !isDestroyed) then(answer ?: "null")
    }
  }

  private fun parseObject(raw: String): JSONObject? =
    if (raw == "null") null else runCatching { JSONObject(raw) }.getOrNull()

  private fun askState(then: (JSONObject?) -> Unit) = ask("state") { then(parseObject(it)) }

  private fun later(ms: Long, then: () -> Unit) {
    main.postDelayed({ if (!isFinishing && !isDestroyed) then() }, ms)
  }

  /** Waits for the page, and for the person while the site checks for one. */
  private fun look() {
    if (failed) says.text = "The site can't be reached. Check this phone's internet, then try again."
    if (!loaded || failed) return later(500, ::look)
    askState { state ->
      if (state == null || state.optBoolean("check")) {
        calm = 0
        if (state != null) says.text = "Pass this site's check, and grabberX goes on"
      } else if (++calm >= 2) {
        says.text = "Reading the page…"
        readUntil = SystemClock.elapsedRealtime() + SCROLL_MS
        return@askState scroll("", 0)
      }
      later(500, ::look)
    }
  }

  /** To the end of the page three times over with nothing new, since a list may load more on the way. */
  private fun scroll(before: String, still: Int) {
    if (still >= 3 || SystemClock.elapsedRealtime() > readUntil) {
      playing = true
      return ask("note") { play(0, SystemClock.elapsedRealtime() + PLAY_MS) }
    }
    ask("note") { seen ->
      ask("scroll") {
        later(450) {
          askState { state ->
            // Another page came in between, or the check is back.
            if (state == null || state.optBoolean("check") || !loaded) {
              calm = 0
              return@askState look()
            }
            val now = "$seen ${state.optInt("height")}"
            val end = state.optDouble("at") >= state.optInt("height") - 4
            scroll(now, if (end && now == before) still + 1 else 0)
          }
        }
      }
    }
  }

  /** Starts the page's player and waits for its video, as `play` in browse.cjs does. The person may press play as well. */
  private fun play(turn: Int, until: Long) {
    running = false
    for (frame in frames) frame.postMessage("player")
    ask("player") { answer ->
      val main = parseObject(answer)
      if (main == null) return@ask endPlay("no player")
      if (turn == 0) says.text = "Starting the video…"
      note(main)
      // The frames have answered by then.
      later(1000) {
        val found = players.values.any { it.list != null || it.seconds >= LONG_S }
        if ((found && turn > 0) || SystemClock.elapsedRealtime() > until) {
          return@later endPlay("a player (${main.optString("kind")}), pressed ${presses}x, videos found: ${played().length()}")
        }
        if (!found && !running && turn % 3 == 1 && presses < 4) press(main)
        play(turn + 1, until)
      }
    }
  }

  private fun press(main: JSONObject) {
    val width = main.optInt("width")
    if (width <= 0) return
    presses++
    val scale = web.width.toFloat() / width
    val x = main.optInt("x") * scale
    val y = main.optInt("y") * scale
    if (x < 0 || y < 0 || x >= web.width || y >= web.height) return
    val now = SystemClock.uptimeMillis()
    for ((action, at) in listOf(MotionEvent.ACTION_DOWN to now, MotionEvent.ACTION_UP to now + 60)) {
      val event = MotionEvent.obtain(now, at, action, x, y, 0)
      web.dispatchTouchEvent(event)
      event.recycle()
    }
  }

  private fun endPlay(look: String) {
    playing = false
    says.text = "Reading the page…"
    read(look)
  }

  /** Each player's stream, or else the longest file it played. */
  private fun played(): JSONArray {
    val found = JSONArray()
    for (player in players.values) {
      val url = player.list ?: player.file ?: continue
      found.put(JSONObject().put("url", url).put("referer", player.url))
    }
    // An Android too old to ask the frames still sees what they ask for.
    if (found.length() == 0) synchronized(streams) { streams.firstOrNull() }?.let { found.put(JSONObject().put("url", it)) }
    return found
  }

  private fun read(look: String) = ask("read") { answer ->
    val page = parseObject(answer) ?: return@ask later(500, ::look)
    val address = page.optString("url")
    if (address.isEmpty()) return@ask later(500, ::look)
    val next = if (page.isNull("next")) null else page.optString("next").ifEmpty { null }
    pages.put(
      JSONObject().put("url", address).put("title", page.optString("title")).put("look", look).put("html", page.optString("html")).put("seen", page.optString("seen"))
        .put("streams", played()),
    )
    visited.add(address)
    if (next != null && next !in visited && pages.length() < MAX_PAGES && Uri.parse(next).host == Uri.parse(address).host) {
      open(next)
      look()
    } else {
      save(address)
    }
  }

  private fun save(address: String) {
    // Android tells a cookie's name and value, not which hosts it is for: the site itself and what is under it.
    val domain = ".${Uri.parse(address).host.orEmpty().removePrefix("www.")}"
    val cookies = JSONArray()
    for (pair in CookieManager.getInstance().getCookie(address).orEmpty().split(';')) {
      val at = pair.indexOf('=')
      if (at < 1) continue
      cookies.put(JSONObject().put("name", pair.substring(0, at).trim()).put("value", pair.substring(at + 1).trim()).put("domain", domain).put("path", "/"))
    }
    val saved = JSONObject().put("pages", pages).put("userAgent", web.settings.userAgentString).put("cookies", cookies)
    thread {
      val written = try {
        target.parentFile?.mkdirs()
        target.writeText(saved.toString())
        true
      } catch (error: Exception) {
        Log.w(TAG, "A page that was read couldn't be kept.", error)
        target.delete()
        false
      }
      runOnUiThread {
        if (isFinishing || isDestroyed) {
          target.delete()
        } else {
          done = written
          finish()
        }
      }
    }
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() = finish()

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    if (::web.isInitialized) web.destroy()
    if (isFinishing) {
      answer?.invoke(done)
      answer = null
    }
    super.onDestroy()
  }

  companion object {
    private const val URL = "url"
    private const val FILE = "file"
    private const val OPENING = "Opening the site…"
    private const val SCROLL_MS = 40_000L
    private const val MAX_PAGES = 30
    private const val MAX_FRAMES = 60
    /** An advertisement before a video is shorter than `LONG_S`, so what is shorter is waited past. */
    private const val PLAY_MS = 25_000L
    private const val LONG_S = 60.0
    private val STREAM = Regex("\\.(m3u8|mpd)(\\?|$)", RegexOption.IGNORE_CASE)
    private val LOCAL = Regex("localhost|.*\\.(localhost|local|internal|lan|home)|(0|10|127)\\..*|169\\.254\\..*|192\\.168\\..*|172\\.(1[6-9]|2\\d|3[01])\\..*|100\\.(6[4-9]|[7-9]\\d|1[01]\\d|12[0-7])\\..*")
    private val NUMERIC_HOST = Regex("(?:0x[0-9a-f]+|\\d+)(?:\\.(?:0x[0-9a-f]+|\\d+)){0,3}")
    private val CANONICAL_IPV4 = Regex("(?:0|[1-9]\\d{0,2})(?:\\.(?:0|[1-9]\\d{0,2})){3}")
    private var answer: ((Boolean) -> Unit)? = null

    private fun isWeb(address: Uri) = (address.scheme == "https" || address.scheme == "http") && !address.host.isNullOrEmpty()

    /** A name without a dot is one of this network's, and so is an IPv6 address that isn't out on the internet. */
    private fun isLocal(host: String): Boolean {
      val name = host.lowercase().trim().trim('[', ']').trimEnd('.')
      if (name.isEmpty()) return false
      if (':' in name) {
        if (!name.startsWith("2") && !name.startsWith("3")) return true
        // Block 6to4 (2002::/16), Teredo (2001:0::/32), and documentation (2001:db8::/32).
        return name.startsWith("2002:") || name.startsWith("2001:0:") || name.startsWith("2001:0000:") || name.startsWith("2001::") || name.startsWith("2001:db8:")
      }
      if (NUMERIC_HOST.matches(name)) {
        if (!CANONICAL_IPV4.matches(name)) return true
        if (name.split('.').any { (it.toIntOrNull() ?: 256) > 255 }) return true
        return LOCAL.matches(name)
      }
      return '.' !in name || LOCAL.matches(name)
    }

    /** Opens the page; `then` gets whether `file` holds what was read. Call on the main thread. */
    fun open(context: Context, url: String, file: File, then: (Boolean) -> Unit) {
      answer?.invoke(false)
      answer = then
      context.startActivity(Intent(context, PageActivity::class.java).putExtra(URL, url).putExtra(FILE, file.path))
    }
  }
}
