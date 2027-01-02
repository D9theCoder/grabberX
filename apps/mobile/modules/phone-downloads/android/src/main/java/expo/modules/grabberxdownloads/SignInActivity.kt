package expo.modules.grabberxdownloads

import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.ViewGroup
import android.webkit.CookieManager
import android.webkit.WebResourceRequest
import android.webkit.WebSettings
import android.webkit.WebStorage
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

/**
 * The site's own sign-in page. grabberX never sees the password: it waits until the site has made a session, keeps
 * that, and closes.
 */
class SignInActivity : Activity() {
  private lateinit var site: SignInSite
  private lateinit var web: WebView
  private lateinit var address: TextView
  private val main = Handler(Looper.getMainLooper())
  private val visitedOrigins = LinkedHashSet<String>()
  private var done = false

  @SuppressLint("SetJavaScriptEnabled")
  override fun onCreate(state: Bundle?) {
    super.onCreate(state)
    val asked = SignInSite.of(intent.getStringExtra(SITE))
    if (asked == null) {
      finish()
      return
    }
    site = asked
    rememberOrigin(site.home)
    rememberOrigin(site.start)
    val pad = (12 * resources.displayMetrics.density).toInt()
    address = TextView(this).apply {
      textSize = 14f
      maxLines = 1
      ellipsize = android.text.TextUtils.TruncateAt.END
    }
    val bar = LinearLayout(this).apply {
      gravity = Gravity.CENTER_VERTICAL
      setPadding(pad, pad / 2, pad / 2, pad / 2)
      addView(address, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
      addView(Button(this@SignInActivity, null, android.R.attr.borderlessButtonStyle).apply {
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
      // Sites turn away a page that says it is inside an app.
      userAgentString = userAgentString.replace("; wv", "").replace(Regex(" Version/[0-9.]+"), "")
    }
    CookieManager.getInstance().setAcceptCookie(true)
    web.webViewClient = object : WebViewClient() {
      // Links to an app of the site's would leave the sign-in.
      override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean = request.url.scheme != "https"

      override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
        if (!url.isNullOrEmpty()) rememberOrigin(url)
        address.text = android.net.Uri.parse(url ?: "").host ?: ""
      }
    }
    forget {
      web.loadUrl(site.start)
      look()
    }
  }

  /** The session arrives in an answer between pages, so it is looked for once a second. */
  private fun look() {
    if (isFinishing || isDestroyed) return
    val cookies = cookies()
    if (site.proof.all { !cookies[it].isNullOrEmpty() }) {
      Sessions.save(this, site, cookies)
      done = true
      finish()
      return
    }
    main.postDelayed(::look, 1000)
  }

  private fun cookies(): Map<String, String> =
    (CookieManager.getInstance().getCookie(site.home) ?: "").split(';').mapNotNull {
      val at = it.indexOf('=')
      if (at < 1) null else it.substring(0, at).trim() to it.substring(at + 1).trim()
    }.toMap()

  private fun rememberOrigin(url: String) {
    val parsed = android.net.Uri.parse(url)
    val host = parsed.host ?: return
    if (parsed.scheme == "https") visitedOrigins.add("https://$host")
  }

  /** The session lives encrypted in `Sessions`; clear only this sign-in's origins so PageActivity cookies stay intact. */
  private fun forget(then: () -> Unit) {
    val storage = WebStorage.getInstance()
    val manager = CookieManager.getInstance()
    for (origin in visitedOrigins) {
      storage.deleteOrigin(origin)
      val host = android.net.Uri.parse(origin).host ?: continue
      val parts = host.split('.')
      val root = if (parts.size >= 2) parts.takeLast(2).joinToString(".") else host
      val names = manager.getCookie(origin).orEmpty().split(';').mapNotNull {
        val at = it.indexOf('=')
        if (at < 1) null else it.substring(0, at).trim()
      }
      for (name in names) {
        manager.setCookie(origin, "$name=; Max-Age=0; Path=/")
        manager.setCookie(origin, "$name=; Max-Age=0; Domain=.$host; Path=/")
        if (root != host) manager.setCookie(origin, "$name=; Max-Age=0; Domain=.$root; Path=/")
      }
    }
    manager.flush()
    then()
  }

  @Deprecated("Deprecated in Java")
  override fun onBackPressed() {
    if (web.canGoBack()) web.goBack() else finish()
  }

  override fun onDestroy() {
    main.removeCallbacksAndMessages(null)
    if (::web.isInitialized) {
      forget { CookieManager.getInstance().flush() }
      web.destroy()
    }
    if (isFinishing) {
      answer?.invoke(done)
      answer = null
    }
    super.onDestroy()
  }

  companion object {
    private const val SITE = "site"
    private var answer: ((Boolean) -> Unit)? = null

    /** Opens the page; `then` gets whether a session was made. Call on the main thread. */
    fun open(context: Context, site: SignInSite, then: (Boolean) -> Unit) {
      answer?.invoke(false)
      answer = then
      context.startActivity(Intent(context, SignInActivity::class.java).putExtra(SITE, site.id))
    }
  }
}
