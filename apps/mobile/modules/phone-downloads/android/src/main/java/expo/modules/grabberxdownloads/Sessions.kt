package expo.modules.grabberxdownloads

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.util.Log
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONObject

/** A site the phone can sign in to, and how to tell that it worked. */
enum class SignInSite(val id: String, val label: String, val category: String, val start: String, val home: String, val proof: List<String>) {
  X("x", "X", "twitter", "https://x.com/i/flow/login", "https://x.com", listOf("auth_token", "ct0")),
  INSTAGRAM("instagram", "Instagram", "instagram", "https://www.instagram.com/accounts/login/", "https://www.instagram.com", listOf("sessionid", "csrftoken")),
  TIKTOK("tiktok", "TikTok", "tiktok", "https://www.tiktok.com/login", "https://www.tiktok.com", listOf("sessionid"));

  companion object {
    fun of(id: String?): SignInSite? = entries.firstOrNull { it.id == id }
  }
}

/** The sites' sessions, encrypted with a key that never leaves the phone's keystore. Never logged, never sent to the PC. */
object Sessions {
  private const val KEYSTORE = "AndroidKeyStore"
  private const val KEY_ALIAS = "grabberx.sites"
  private const val CIPHER = "AES/GCM/NoPadding"

  private fun prefs(context: Context) = context.applicationContext.getSharedPreferences("grabberx.sites", Context.MODE_PRIVATE)

  fun save(context: Context, site: SignInSite, cookies: Map<String, String>) {
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val data = cipher.doFinal(JSONObject(cookies).toString().toByteArray())
    val sealed = "${Base64.encodeToString(cipher.iv, Base64.NO_WRAP)}:${Base64.encodeToString(data, Base64.NO_WRAP)}"
    prefs(context).edit().putString(site.id, sealed).apply()
  }

  fun remove(context: Context, site: SignInSite) = prefs(context).edit().remove(site.id).apply()

  private fun read(context: Context, site: SignInSite): JSONObject? = try {
    prefs(context).getString(site.id, null)?.let { sealed ->
      val (iv, data) = sealed.split(':', limit = 2).map { Base64.decode(it, Base64.NO_WRAP) }
      val cipher = Cipher.getInstance(CIPHER)
      cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, iv))
      JSONObject(String(cipher.doFinal(data), Charsets.UTF_8))
    }
  } catch (error: Exception) {
    // Restored from another phone, or the key is gone: the same as not signed in.
    Log.w(TAG, "The session for ${site.id} couldn't be opened.")
    null
  }

  fun signedIn(context: Context): List<String> = SignInSite.entries.filter { read(context, it) != null }.map { it.id }

  /** Cookies by gallery-dl's name for the site. */
  fun forRun(context: Context): JSONObject = JSONObject().also { all ->
    for (site in SignInSite.entries) read(context, site)?.let { all.put(site.category, it) }
  }

  @Synchronized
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
}
