package expo.modules.grabberxsystem

import android.content.Context
import android.content.SharedPreferences
import android.util.Base64
import java.lang.reflect.InvocationTargetException
import java.net.Socket
import java.security.KeyStore
import java.security.MessageDigest
import java.security.Provider
import java.security.Security
import java.security.cert.CertificateException
import java.security.cert.X509Certificate
import javax.net.ssl.HttpsURLConnection
import javax.net.ssl.ManagerFactoryParameters
import javax.net.ssl.SSLContext
import javax.net.ssl.SSLEngine
import javax.net.ssl.TrustManager
import javax.net.ssl.TrustManagerFactory
import javax.net.ssl.TrustManagerFactorySpi
import javax.net.ssl.X509ExtendedTrustManager

/**
 * Lets the app talk HTTPS to the PC it paired with (ADR-18). The PC signs its own certificates with a root of its own,
 * which no phone trusts; the pairing code carries SHA-256 of that root's public key (the "pin"), and a chain is trusted
 * when Android trusts it or when its leaf was signed by a root with that pin. Nothing else is trusted that wasn't before.
 *
 * It works the way Android's own network security config does: a security provider placed first answers for the
 * default trust manager factory, so OkHttp (fetch, expo-image, expo-video) and HttpURLConnection (the app's own
 * modules) all go through it without being changed. Installed when the app process starts, before any request, from
 * [GrabberxSystemPackage]; the pins live in shared preferences, so background jobs and the widget have them too.
 */
object PcTrust {
  private const val PREFS = "grabberx.pc-trust"
  private const val KEY = "pins"
  const val PROVIDER = "GrabberxPcTrust"
  private val PIN = Regex("^[A-Za-z0-9_-]{43}$")

  @Volatile private var pins: Set<String> = emptySet()
  private var prefs: SharedPreferences? = null
  private var installed = false

  @Synchronized
  fun install(context: Context) {
    if (installed) return
    val store = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    prefs = store
    pins = store.getStringSet(KEY, emptySet())?.filter { PIN.matches(it) }?.toSet() ?: emptySet()
    try {
      if (Security.getProvider(PROVIDER) == null) Security.insertProviderAt(PcTrustProvider(), 1)
      // HttpURLConnection keeps the factory it made first; one made before this would not know the pins.
      val tls = SSLContext.getInstance("TLS")
      tls.init(null, systemTrustManagers(), null)
      HttpsURLConnection.setDefaultSSLSocketFactory(tls.socketFactory)
      installed = true
    } catch (_: Exception) {
      // Android's own trust stays as it was; the PC then can't be reached over HTTPS, and nothing else changes.
    }
  }

  /** The pins of the PCs this phone is paired with; an empty list trusts none. */
  @Synchronized
  fun setPins(context: Context, next: List<String>) {
    install(context)
    val clean = next.filter { PIN.matches(it) }.toSet()
    pins = clean
    prefs?.edit()?.putStringSet(KEY, clean)?.commit()
  }

  private fun systemTrustManagers(): Array<TrustManager> {
    val factory = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm())
    factory.init(null as KeyStore?)
    return factory.trustManagers
  }

  /** The provider Android would have used without this one. */
  fun nextProvider(): Provider =
    Security.getProviders().first { it.name != PROVIDER && it.getService("TrustManagerFactory", "PKIX") != null }

  /** A leaf for a server, signed directly by a root whose public key is pinned, both in date. */
  fun accepts(chain: Array<out X509Certificate>?): Boolean {
    val current = pins
    if (chain == null || chain.size < 2 || current.isEmpty()) return false
    val leaf = chain[0]
    val root = chain[1]
    return try {
      pinOf(root) in current &&
        root.basicConstraints >= 0 &&
        leaf.basicConstraints < 0 &&
        leaf.issuerX500Principal == root.subjectX500Principal &&
        run {
          leaf.verify(root.publicKey)
          leaf.checkValidity()
          root.checkValidity()
          true
        }
    } catch (_: Exception) {
      false
    }
  }

  private fun pinOf(cert: X509Certificate): String {
    val digest = MessageDigest.getInstance("SHA-256").digest(cert.publicKey.encoded)
    return Base64.encodeToString(digest, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
  }
}

@Suppress("DEPRECATION")
class PcTrustProvider : Provider(PcTrust.PROVIDER, 1.0, "System trust, plus the grabberX PC this phone paired with") {
  init {
    put("TrustManagerFactory.PKIX", PcTrustFactory::class.java.name)
  }
}

/** Android's own factory, with its system trust managers wrapped. One made with a key store of its own is left alone. */
class PcTrustFactory : TrustManagerFactorySpi() {
  private val delegate: TrustManagerFactory = TrustManagerFactory.getInstance("PKIX", PcTrust.nextProvider())
  private var systemTrust = false

  override fun engineInit(ks: KeyStore?) {
    delegate.init(ks)
    systemTrust = ks == null
  }

  override fun engineInit(spec: ManagerFactoryParameters?) {
    delegate.init(spec)
    systemTrust = false
  }

  override fun engineGetTrustManagers(): Array<TrustManager> =
    delegate.trustManagers.map { manager ->
      if (systemTrust && manager is X509ExtendedTrustManager) PinFallbackTrustManager(manager) else manager
    }.toTypedArray()
}

/** Asks Android first; only a chain Android refuses is held against the pins. */
class PinFallbackTrustManager(private val base: X509ExtendedTrustManager) : X509ExtendedTrustManager() {
  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?) = base.checkClientTrusted(chain, authType)

  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) =
    base.checkClientTrusted(chain, authType, socket)

  override fun checkClientTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) =
    base.checkClientTrusted(chain, authType, engine)

  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?) =
    orPinned(chain) { base.checkServerTrusted(chain, authType) }

  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, socket: Socket?) =
    orPinned(chain) { base.checkServerTrusted(chain, authType, socket) }

  override fun checkServerTrusted(chain: Array<out X509Certificate>?, authType: String?, engine: SSLEngine?) =
    orPinned(chain) { base.checkServerTrusted(chain, authType, engine) }

  override fun getAcceptedIssuers(): Array<X509Certificate> = base.acceptedIssuers

  /**
   * Android's own trust managers have this, and X509TrustManagerExtensions and Conscrypt look for it by name, so it is
   * passed on when the wrapped one has it.
   */
  fun checkServerTrusted(chain: Array<X509Certificate>, authType: String, host: String): List<X509Certificate> {
    val method = runCatching {
      base.javaClass.getMethod("checkServerTrusted", Array<X509Certificate>::class.java, String::class.java, String::class.java)
    }.getOrNull()
    return try {
      if (method == null) {
        base.checkServerTrusted(chain, authType)
        chain.toList()
      } else {
        @Suppress("UNCHECKED_CAST")
        (method.invoke(base, chain, authType, host) as List<X509Certificate>)
      }
    } catch (error: InvocationTargetException) {
      val cause = error.targetException
      if (cause is CertificateException && PcTrust.accepts(chain)) chain.toList() else throw cause
    } catch (error: CertificateException) {
      if (PcTrust.accepts(chain)) chain.toList() else throw error
    }
  }

  private inline fun orPinned(chain: Array<out X509Certificate>?, check: () -> Unit) {
    try {
      check()
    } catch (error: CertificateException) {
      if (!PcTrust.accepts(chain)) throw error
    }
  }
}
