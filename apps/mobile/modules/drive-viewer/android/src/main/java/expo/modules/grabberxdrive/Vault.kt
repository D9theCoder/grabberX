package expo.modules.grabberxdrive

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Log
import java.io.File
import java.io.IOException
import java.security.KeyStore
import java.util.Base64
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import org.json.JSONException
import org.json.JSONObject

const val TAG = "GrabberxDrive"

fun String.fromBase64(): ByteArray = Base64.getDecoder().decode(this)
fun ByteArray.toBase64(): String = Base64.getEncoder().encodeToString(this)

/** What the PC handed over. None of it is ever logged, given to JavaScript or sent anywhere but to Google. */
class Grant(val json: JSONObject) {
  val id: String = json.getString("id")
  val clientId: String = json.getString("clientId")
  val clientSecret: String? = json.optString("clientSecret").ifEmpty { null }
  val refreshToken: String = json.getString("refreshToken")
  private val keys: Map<String, ByteArray> = json.getJSONArray("keys").let { list ->
    (0 until list.length()).associate { list.getJSONObject(it).let { key -> key.getString("id") to key.getString("secret").fromBase64() } }
  }

  fun key(id: String): ByteArray? = keys[id]
}

/**
 * This phone's key pair and the PC's grant, in one file encrypted with a key that never leaves Android's keystore. The
 * file is in the folder Android leaves out of backups, so neither reaches another phone.
 */
class Vault(context: Context) {
  private val file = File(context.noBackupFilesDir, "drive.box")
  private var content: JSONObject? = null

  /** The grant as it was last read, as every tile and every request to Google asks for it. */
  private class Read(val grant: Grant?)

  @Volatile
  private var read: Read? = null

  /** Throws while the keystore can't answer, which must not pass for a phone that was never set up. */
  @Synchronized
  private fun content(): JSONObject = content ?: (read() ?: JSONObject()).also { content = it }

  @Synchronized
  private fun change(edit: JSONObject.() -> Unit) {
    val next = JSONObject(content().toString()).apply(edit)
    val cipher = Cipher.getInstance(CIPHER)
    cipher.init(Cipher.ENCRYPT_MODE, key())
    val sealed = cipher.iv + cipher.doFinal(next.toString().toByteArray())
    val temp = File(file.path + ".tmp")
    temp.writeBytes(sealed)
    if (!temp.renameTo(file)) throw IOException("Couldn't keep the Drive access.")
    content = next
    read = null
  }

  /** The public half of this phone's own pair, which is made the first time it is asked for. */
  @Synchronized
  fun publicKey(): String {
    content().optString("publicKey").ifEmpty { null }?.let { return it }
    val pair = newKeyPair()
    change {
      put("publicKey", pair.public.encoded.toBase64())
      put("privateKey", pair.private.encoded.toBase64())
    }
    return content().getString("publicKey")
  }

  @Synchronized
  fun accept(ephemeral: String, nonce: String, data: String) {
    val own = content()
    val text = openGrant(own.getString("privateKey").fromBase64(), own.getString("publicKey").fromBase64(), ephemeral.fromBase64(), nonce.fromBase64(), data.fromBase64())
    val grant = JSONObject(text)
    Grant(grant)
    change { put("grant", grant) }
  }

  /** Null without a grant, and while it can't be read; only the first is remembered. */
  fun grant(): Grant? {
    read?.let { return it.grant }
    return synchronized(this) {
      read?.let { return it.grant }
      val held = try {
        content()
      } catch (_: IOException) {
        return null
      }
      Read(held.optJSONObject("grant")?.let { runCatching { Grant(it) }.getOrNull() }).also { read = it }.grant
    }
  }

  /** Forgets the sign-in and the keys, and keeps the pair: the PC knows this phone by it. */
  @Synchronized
  fun dropGrant() {
    try {
      if (content().has("grant")) change { remove("grant") }
    } catch (_: Exception) {
      // What must go can't be told from the pair now, so both go.
      wipe()
    }
  }

  @Synchronized
  fun wipe() {
    content = JSONObject()
    read = null
    file.delete()
    File(file.path + ".tmp").delete()
    runCatching { KeyStore.getInstance(KEYSTORE).apply { load(null) }.deleteEntry(ALIAS) }
  }

  private fun read(): JSONObject? {
    if (!file.exists()) return null
    try {
      val sealed = file.readBytes()
      val key = savedKey()
      if (key == null || sealed.size < NONCE_BYTES + TAG_BYTES) return lost()
      val cipher = Cipher.getInstance(CIPHER)
      cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BYTES * 8, sealed, 0, NONCE_BYTES))
      return JSONObject(String(cipher.doFinal(sealed, NONCE_BYTES, sealed.size - NONCE_BYTES), Charsets.UTF_8))
    } catch (_: KeyPermanentlyInvalidatedException) {
      return lost()
    } catch (_: AEADBadTagException) {
      return lost()
    } catch (_: JSONException) {
      return lost()
    } catch (error: Exception) {
      // The keystore may answer again in a moment, so the file and the pair in it stay.
      Log.w(TAG, "The Drive access on this phone can't be opened right now: ${error.javaClass.simpleName}")
      throw IOException("This phone's Drive access can't be opened right now.")
    }
  }

  /** The keystore lost its key, or the file is damaged. A new pair is made, so the phone pairs again for the PC to hand everything over. */
  private fun lost(): JSONObject? {
    Log.w(TAG, "The Drive access on this phone is lost.")
    return null
  }

  private fun savedKey(): SecretKey? = KeyStore.getInstance(KEYSTORE).apply { load(null) }.getKey(ALIAS, null) as? SecretKey

  private fun key(): SecretKey {
    savedKey()?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
    generator.init(
      KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setKeySize(256)
        .build(),
    )
    return generator.generateKey()
  }

  companion object {
    private const val KEYSTORE = "AndroidKeyStore"
    private const val ALIAS = "grabberx.drive"
    private const val CIPHER = "AES/GCM/NoPadding"
  }
}
