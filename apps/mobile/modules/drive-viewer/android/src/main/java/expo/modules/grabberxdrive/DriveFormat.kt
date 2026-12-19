package expo.modules.grabberxdrive

import java.io.IOException
import java.nio.ByteBuffer
import java.security.GeneralSecurityException
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/*
 * Reads the files the PC encrypted before it put them on Google Drive. The format is the PC's, described in
 * apps/desktop/src/server/drive/crypto.ts (ADR-21); fixtures/format-v1.json is read by the tests of both. This side
 * only ever opens: there is nothing here that could write such a file.
 */

private const val DOMAIN = "grabberx.drive.v1"
const val HEADER_BYTES = 64
const val TAG_BYTES = 16
const val NONCE_BYTES = 12

/** The bytes aren't the ones that were encrypted. */
class DamagedException : IOException("This file on Google Drive is damaged or was changed, so it can't be opened.")

// Looking one up in Android's providers costs more than opening a small record with it, so each thread keeps its own.
private val macs = object : ThreadLocal<Mac>() {
  override fun initialValue(): Mac = Mac.getInstance("HmacSHA256")
}
private val ciphers = object : ThreadLocal<Cipher>() {
  override fun initialValue(): Cipher = Cipher.getInstance("AES/GCM/NoPadding")
}

private fun hmac(key: ByteArray, vararg parts: ByteArray): ByteArray {
  val mac = macs.get()!!
  mac.init(SecretKeySpec(key, "HmacSHA256"))
  parts.forEach(mac::update)
  return mac.doFinal()
}

/** HKDF-SHA256 (RFC 5869) for one 32-byte key, which is its first round. */
fun hkdf(secret: ByteArray, salt: ByteArray, info: String): ByteArray = hmac(hmac(salt, secret), info.toByteArray(), byteArrayOf(1))

private fun decipher(key: SecretKeySpec, nonce: ByteArray, context: ByteArray): Cipher = ciphers.get()!!.apply {
  init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BYTES * 8, nonce))
  updateAAD(context)
}

/** AES-256-GCM, `ciphertext | tag` in `sealed`. Nothing comes back unless the tag matches. */
fun openGcm(key: ByteArray, nonce: ByteArray, context: ByteArray, sealed: ByteArray, from: Int = 0, length: Int = sealed.size - from): ByteArray {
  if (length < TAG_BYTES) throw DamagedException()
  try {
    return decipher(SecretKeySpec(key, "AES"), nonce, context).doFinal(sealed, from, length)
  } catch (_: GeneralSecurityException) {
    throw DamagedException()
  }
}

/** As `openGcm`, straight into `target` at `at`. */
private fun openGcmInto(key: SecretKeySpec, nonce: ByteArray, context: ByteArray, sealed: ByteArray, from: Int, length: Int, target: ByteArray, at: Int) {
  val plain = length - TAG_BYTES
  try {
    val cipher = decipher(key, nonce, context)
    val written =
      if (target.size - at >= length) cipher.doFinal(sealed, from, length, target, at)
      // Android's cipher wants room for the tag too, which the end of `target` doesn't have.
      else cipher.doFinal(sealed, from, length).let { last -> last.copyInto(target, at).let { last.size } }
    if (written != plain) throw DamagedException()
  } catch (_: GeneralSecurityException) {
    throw DamagedException()
  }
}

/** `nonce | ciphertext | tag`. */
private fun openBlob(key: ByteArray, context: ByteArray, sealed: ByteArray): ByteArray {
  if (sealed.size < NONCE_BYTES + TAG_BYTES) throw DamagedException()
  return openGcm(key, sealed.copyOf(NONCE_BYTES), context, sealed, NONCE_BYTES)
}

/** A file's real name and size, or a folder's account, from the record in its properties. `kind` is "file" or "folder". */
fun openRecord(secret: ByteArray, salt: ByteArray, kind: String, sealed: ByteArray): String =
  String(openBlob(hkdf(secret, salt, "$DOMAIN record"), "$DOMAIN $kind".toByteArray(), sealed), Charsets.UTF_8)

/** One encrypted file. `size` is the file's own length. */
class SealedFile(secret: ByteArray, keyId: ByteArray, salt: ByteArray, val size: Long, val blockBytes: Int, private val thumbBytes: Int) {
  private val dataKey = SecretKeySpec(hkdf(secret, salt, "$DOMAIN data"), "AES")
  private val thumbKey by lazy { hkdf(secret, salt, "$DOMAIN thumbnail") }
  private val stride = (blockBytes + TAG_BYTES).toLong()

  /** Authenticated with every block, so a changed size or a block of another file doesn't open. */
  private val header: ByteArray = ByteBuffer.allocate(HEADER_BYTES)
    .put("GBXE".toByteArray()).put(1).put(ByteArray(3))
    .putInt(blockBytes).putInt(thumbBytes).putLong(size)
    .put(keyId).put(salt)
    .array()

  /** Where the sealed thumbnail is in the encrypted file. */
  val thumbRange: LongRange get() = HEADER_BYTES.toLong() until HEADER_BYTES.toLong() + thumbBytes

  fun openThumbnail(sealed: ByteArray): ByteArray = openBlob(thumbKey, header, sealed)

  private fun blockStart(index: Long) = HEADER_BYTES + thumbBytes + index * stride
  private fun plainBytes(index: Long) = minOf(blockBytes.toLong(), size - index * blockBytes).coerceAtLeast(0).toInt()

  /** The bytes of the encrypted file that hold blocks `first..last`. */
  fun rangeOf(first: Long, last: Long): LongRange = blockStart(first) until blockStart(last) + plainBytes(last) + TAG_BYTES

  /** Opens blocks `first..last`, given exactly the bytes `rangeOf` names. Many of them are opened on several cores. */
  fun openBlocks(first: Long, last: Long, sealed: ByteArray): ByteArray {
    val range = rangeOf(first, last)
    if (sealed.size.toLong() != range.last - range.first + 1) throw DamagedException()
    val count = (last - first + 1).toInt()
    val plain = ByteArray(sealed.size - count * TAG_BYTES)
    // Every block but the file's last is full, so where each one goes is known without opening those before it.
    Cores.split(count, SHARE_BYTES / blockBytes + 1) { part ->
      val nonce = ByteBuffer.allocate(NONCE_BYTES)
      for (step in part) {
        val index = first + step
        nonce.clear()
        nonce.putInt(0).putLong(index)
        openGcmInto(dataKey, nonce.array(), header, sealed, (step * stride).toInt(), plainBytes(index) + TAG_BYTES, plain, step * blockBytes)
      }
    }
    return plain
  }

  private companion object {
    /** Less than this isn't worth handing to another core. */
    const val SHARE_BYTES = 512 * 1024
  }
}
