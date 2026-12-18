package expo.modules.grabberxdrive

import java.security.KeyFactory
import java.security.KeyPair
import java.security.KeyPairGenerator
import java.security.spec.ECGenParameterSpec
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import javax.crypto.KeyAgreement

/*
 * Opens the Drive access the PC sealed to this phone (ADR-37; phone-access.ts makes it). On Wi-Fi the phone and the PC
 * talk plain HTTP, so the sign-in and keys are encrypted to a key pair whose private half never leaves this phone.
 */

private const val DOMAIN = "grabberx.phone-drive.v1"

fun newKeyPair(): KeyPair = KeyPairGenerator.getInstance("EC").apply { initialize(ECGenParameterSpec("secp256r1")) }.generateKeyPair()

/** `publicKey` and `ephemeral` are SPKI, `privateKey` is PKCS #8. */
fun openGrant(privateKey: ByteArray, publicKey: ByteArray, ephemeral: ByteArray, nonce: ByteArray, data: ByteArray): String {
  val keys = KeyFactory.getInstance("EC")
  val agreement = KeyAgreement.getInstance("ECDH")
  agreement.init(keys.generatePrivate(PKCS8EncodedKeySpec(privateKey)))
  agreement.doPhase(keys.generatePublic(X509EncodedKeySpec(ephemeral)), true)
  val key = hkdf(agreement.generateSecret(), ephemeral + publicKey, DOMAIN)
  return String(openGcm(key, nonce, DOMAIN.toByteArray(), data), Charsets.UTF_8)
}
