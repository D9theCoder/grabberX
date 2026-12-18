package expo.modules.grabberxdrive

import java.io.ByteArrayOutputStream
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

private fun hmac(key: ByteArray, vararg parts: ByteArray): ByteArray {
  val mac = Mac.getInstance("HmacSHA256")
  mac.init(SecretKeySpec(key, "HmacSHA256"))
  parts.forEach(mac::update)
  return mac.doFinal()
}

/** HKDF-SHA256 (RFC 5869) for one 32-byte key, which is its first round. */
fun hkdf(secret: ByteArray, salt: ByteArray, info: String): ByteArray = hmac(hmac(salt, secret), info.toByteArray(), byteArrayOf(1))

/** AES-256-GCM, `ciphertext | tag` in `sealed`. Nothing comes back unless the tag matches. */
fun openGcm(key: ByteArray, nonce: ByteArray, context: ByteArray, sealed: ByteArray, from: Int = 0, length: Int = sealed.size - from): ByteArray {
  if (length < TAG_BYTES) throw DamagedException()
  val cipher = Cipher.getInstance("AES/GCM/NoPadding")
  cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(TAG_BYTES * 8, nonce))
  cipher.updateAAD(context)
  try {
    return cipher.doFinal(sealed, from, length)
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
  private val dataKey = hkdf(secret, salt, "$DOMAIN data")
  private val thumbKey = hkdf(secret, salt, "$DOMAIN thumbnail")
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

  /** Opens blocks `first..last`, given exactly the bytes `rangeOf` names. */
  fun openBlocks(first: Long, last: Long, sealed: ByteArray): ByteArray {
    val range = rangeOf(first, last)
    if (sealed.size.toLong() != range.last - range.first + 1) throw DamagedException()
    val plain = ByteArrayOutputStream(sealed.size)
    var at = 0
    for (index in first..last) {
      val length = plainBytes(index) + TAG_BYTES
      val nonce = ByteBuffer.allocate(NONCE_BYTES).putInt(0).putLong(index).array()
      plain.write(openGcm(dataKey, nonce, header, sealed, at, length))
      at += length
    }
    return plain.toByteArray()
  }
}
