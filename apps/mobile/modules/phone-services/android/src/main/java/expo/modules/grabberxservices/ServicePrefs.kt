package expo.modules.grabberxservices

import android.content.Context
import android.content.SharedPreferences
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONArray

/** The PC's address and the phone's session with it, as the download check needs them with the app closed. */
data class PcSession(val baseUrl: String, val token: String)

/**
 * What the background parts keep between runs: the person's choices for notifications, the app lock and the widget,
 * the PC session (its token encrypted with a key that never leaves the phone's keystore), and which runs were seen.
 */
class ServicePrefs(context: Context) {
  private val prefs: SharedPreferences = context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

  /** The choices the app's Settings show, by name; unknown names are refused. */
  fun choices(): Map<String, String> = CHOICES.mapValues { (key, fallback) -> prefs.getString(key, null) ?: fallback }

  fun setChoice(key: String, value: String): Boolean {
    if (key !in CHOICES) return false
    prefs.edit().putString(key, value).apply()
    return true
  }

  fun choice(key: String): String = prefs.getString(key, null) ?: CHOICES[key] ?: ""

  fun session(): PcSession? {
    val baseUrl = prefs.getString(BASE_URL, null) ?: return null
    val sealed = prefs.getString(TOKEN, null) ?: return null
    val token = open(sealed) ?: return null
    return PcSession(baseUrl, token)
  }

  /** A new PC or a new pairing starts the list of seen runs again, so nothing from before is announced. */
  fun setSession(session: PcSession?) {
    val editor = prefs.edit().remove(SEEN).putBoolean(PRIMED, false).remove(TOLD)
    if (session == null) {
      editor.remove(BASE_URL).remove(TOKEN)
    } else {
      val sealed = seal(session.token)
      if (sealed == null) editor.remove(BASE_URL).remove(TOKEN) else editor.putString(BASE_URL, session.baseUrl).putString(TOKEN, sealed)
    }
    editor.apply()
  }

  /** Whether any session is stored, without opening AndroidKeyStore. */
  fun hasStoredSession(): Boolean = prefs.getString(BASE_URL, null) != null && prefs.getString(TOKEN, null) != null

  /** Whether the session is the one already kept, so the app can hand it over on every start without resetting it. */
  fun hasSession(session: PcSession): Boolean {
    if (prefs.getString(BASE_URL, null) != session.baseUrl) return false
    return session() == session
  }

  /** Run ids already looked at, oldest first. */
  fun seen(): LinkedHashSet<String> {
    val stored = prefs.getString(SEEN, null) ?: return linkedSetOf()
    return try {
      val array = JSONArray(stored)
      LinkedHashSet<String>().apply { for (index in 0 until array.length()) add(array.getString(index)) }
    } catch (error: Exception) {
      linkedSetOf()
    }
  }

  /** The first look only learns what is there; after it, every run that ends is news. */
  val primed: Boolean get() = prefs.getBoolean(PRIMED, false)

  fun saveSeen(ids: Collection<String>) {
    val kept = ids.toList().takeLast(SEEN_KEPT)
    prefs.edit().putString(SEEN, JSONArray(kept).toString()).putBoolean(PRIMED, true).apply()
  }

  /** The accounts with new posts at the last look. Null before the first one, which only learns what is there. */
  fun told(): Set<String>? {
    val stored = prefs.getString(TOLD, null) ?: return null
    return try {
      val array = JSONArray(stored)
      (0 until array.length()).map { array.getString(it) }.toSet()
    } catch (error: Exception) {
      null
    }
  }

  fun saveTold(accounts: Collection<String>) = prefs.edit().putString(TOLD, JSONArray(accounts).toString()).apply()

  private fun key(): SecretKey {
    val store = KeyStore.getInstance(KEYSTORE).apply { load(null) }
    (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .build(),
    )
    return generator.generateKey()
  }

  private fun seal(text: String): String? = try {
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val data = cipher.doFinal(text.toByteArray(Charsets.UTF_8))
    "${Base64.encodeToString(cipher.iv, Base64.NO_WRAP)}:${Base64.encodeToString(data, Base64.NO_WRAP)}"
  } catch (error: Exception) {
    Log.w(TAG, "Could not keep the PC session for the download check.", error)
    null
  }

  // A backup restored to another phone can't be opened there: its key stayed behind, so the app hands it over again.
  private fun open(sealed: String): String? = try {
    val (iv, data) = sealed.split(':', limit = 2).map { Base64.decode(it, Base64.NO_WRAP) }
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
    String(cipher.doFinal(data), Charsets.UTF_8)
  } catch (error: Exception) {
    null
  }

  companion object {
    const val TAG = "grabberX"
    private const val FILE = "grabberx.services"
    private const val KEYSTORE = "AndroidKeyStore"
    private const val KEY_ALIAS = "grabberx.services.session"
    private const val CIPHER = "AES/GCM/NoPadding"
    private const val BASE_URL = "session.baseUrl"
    private const val TOKEN = "session.token"
    private const val SEEN = "runs.seen"
    private const val PRIMED = "runs.primed"
    private const val TOLD = "new.told"
    private const val SEEN_KEPT = 300

    const val NOTIFY = "notify"
    const val NOTIFY_NEW = "notifyNew"
    const val LOCK = "lock"
    const val LOCK_AFTER = "lockAfter"
    const val WIDGET_MODE = "widgetMode"
    const val WIDGET_ACCOUNT = "widgetAccount"

    /** Every choice with what it is until the person picks. */
    private val CHOICES = mapOf(
      NOTIFY to "off",
      NOTIFY_NEW to "off",
      LOCK to "off",
      LOCK_AFTER to "0",
      WIDGET_MODE to "random",
      WIDGET_ACCOUNT to "",
    )
  }
}
