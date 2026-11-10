package dev.blaise.leonis.remote

import java.security.KeyFactory
import java.security.KeyPairGenerator
import java.security.PrivateKey
import java.security.SecureRandom
import java.security.spec.PKCS8EncodedKeySpec
import java.security.spec.X509EncodedKeySpec
import java.util.Base64
import javax.crypto.Cipher
import javax.crypto.KeyAgreement
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/** Prints a topic the only way it may ever be printed: its first 4 chars. */
object Redact {
    fun topic(topic: String?): String = if (topic == null) "none" else topic.take(4) + "…"
}

/**
 * The topics and AES keys of one relay epoch (pairing or session). `H2P` is host → phone.
 * `toString` never prints keys or whole topics.
 */
class DirectionKeys(val topicH2P: String, val topicP2H: String, val keyH2P: ByteArray, val keyP2H: ByteArray) {
    override fun toString() = "DirectionKeys(h2p=${Redact.topic(topicH2P)}, p2h=${Redact.topic(topicP2H)})"
    override fun equals(other: Any?) = other is DirectionKeys && topicH2P == other.topicH2P && topicP2H == other.topicP2H &&
        keyH2P.contentEquals(other.keyH2P) && keyP2H.contentEquals(other.keyP2H)
    override fun hashCode() = topicH2P.hashCode() * 31 + topicP2H.hashCode()

    /** For KeyVault, which wraps these bytes under an AndroidKeyStore key. */
    fun toBytes(): ByteArray = listOf(topicH2P, topicP2H, Hex.encode(keyH2P), Hex.encode(keyP2H)).joinToString("\n").toByteArray()

    companion object {
        fun fromBytes(bytes: ByteArray): DirectionKeys? {
            val p = String(bytes).split('\n')
            if (p.size != 4) return null
            return try { DirectionKeys(p[0], p[1], Hex.decode(p[2]), Hex.decode(p[3])) } catch (e: IllegalArgumentException) { null }
        }
    }
}

/** An ephemeral X25519 key pair; `pub` is the raw 32-byte u-coordinate. */
class Ephemeral(val privateKey: PrivateKey, val pub: ByteArray) {
    override fun toString() = "Ephemeral(<private>)"
}

/**
 * Relay crypto (S3 §9), framework APIs only: HKDF-SHA256 over `javax.crypto.Mac`, AES-256-GCM, and
 * X25519 through `KeyAgreement.getInstance("XDH")` (JVM 11+, Android API 33+).
 */
object RelayCrypto {
    const val SALT = "leonis-relay-v1"
    private val PKCS8_X25519 = Hex.decode("302e020100300506032b656e04220420")
    private val SPKI_X25519 = Hex.decode("302a300506032b656e032100")
    private val BASE_POINT = ByteArray(32).also { it[0] = 9 }

    /** RFC 5869 HKDF-SHA256. */
    fun hkdf(ikm: ByteArray, info: String, length: Int, salt: ByteArray = SALT.toByteArray()): ByteArray {
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(salt, "HmacSHA256"))
        val prk = mac.doFinal(ikm)
        mac.init(SecretKeySpec(prk, "HmacSHA256"))
        val out = ByteArray(length)
        var t = ByteArray(0)
        var done = 0
        var i = 1
        while (done < length) {
            mac.update(t)
            mac.update(info.toByteArray())
            mac.update(i.toByte())
            t = mac.doFinal()
            val n = minOf(t.size, length - done)
            t.copyInto(out, done, 0, n)
            done += n
            i++
        }
        return out
    }

    /** `lns` + 26 lower-case Crockford chars: 29 chars, inside ntfy's `[-_A-Za-z0-9]{1,64}`. */
    fun topicOf(bytes: ByteArray) = "lns" + Base32.encode(bytes).lowercase()

    fun pairingKeys(codeKey: ByteArray) = DirectionKeys(
        topicH2P = topicOf(hkdf(codeKey, "pair topic h2p", 16)), topicP2H = topicOf(hkdf(codeKey, "pair topic p2h", 16)),
        keyH2P = hkdf(codeKey, "pair key h2p", 32), keyP2H = hkdf(codeKey, "pair key p2h", 32),
    )

    fun sessionKeys(codeKey: ByteArray, shared: ByteArray): DirectionKeys {
        val ikm = codeKey + shared
        return DirectionKeys(
            topicH2P = topicOf(hkdf(ikm, "topic h2p", 16)), topicP2H = topicOf(hkdf(ikm, "topic p2h", 16)),
            keyH2P = hkdf(ikm, "key h2p", 32), keyP2H = hkdf(ikm, "key p2h", 32),
        )
    }

    /** A fresh X25519 pair (the platform's default XDH curve is X25519). */
    fun generateEphemeral(): Ephemeral {
        val kp = KeyPairGenerator.getInstance("XDH").generateKeyPair()
        return Ephemeral(kp.private, rawPublic(kp.public.encoded))
    }

    /** A pair from a fixed 32-byte private key (test vectors); the public key is X25519(priv, 9). */
    fun ephemeralFromPrivate(raw: ByteArray): Ephemeral {
        require(raw.size == 32) { "an X25519 private key is 32 bytes" }
        val priv = KeyFactory.getInstance("XDH").generatePrivate(PKCS8EncodedKeySpec(PKCS8_X25519 + raw))
        return Ephemeral(priv, agree(priv, BASE_POINT))
    }

    fun sharedSecret(own: PrivateKey, peerPub: ByteArray): ByteArray {
        require(peerPub.size == 32) { "an X25519 public key is 32 bytes" }
        val s = try { agree(own, peerPub) } catch (e: Exception) { throw IllegalArgumentException("invalid X25519 public key (low-order point)") }
        require(s.any { it.toInt() != 0 }) { "invalid X25519 public key (all-zero shared secret)" }
        return s
    }

    private fun agree(own: PrivateKey, peerPub: ByteArray): ByteArray {
        val pub = KeyFactory.getInstance("XDH").generatePublic(X509EncodedKeySpec(SPKI_X25519 + peerPub))
        val ka = KeyAgreement.getInstance("XDH")
        ka.init(own)
        ka.doPhase(pub, true)
        return ka.generateSecret()
    }

    private fun rawPublic(encoded: ByteArray): ByteArray = when {
        encoded.size == 32 -> encoded
        encoded.size == SPKI_X25519.size + 32 -> encoded.copyOfRange(encoded.size - 32, encoded.size)
        else -> throw IllegalStateException("unexpected X25519 public key encoding")
    }

    fun sealGcm(key: ByteArray, nonce: ByteArray, aad: ByteArray, plain: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        c.updateAAD(aad)
        return c.doFinal(plain)
    }

    /** Throws (javax.crypto.AEADBadTagException and friends) unless sealed under `key` with this AAD. */
    fun openGcm(key: ByteArray, nonce: ByteArray, aad: ByteArray, sealed: ByteArray): ByteArray {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, SecretKeySpec(key, "AES"), GCMParameterSpec(128, nonce))
        c.updateAAD(aad)
        return c.doFinal(sealed)
    }

    fun b64url(bytes: ByteArray): String = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    fun unb64url(text: String): ByteArray = Base64.getUrlDecoder().decode(text)

    val random: SecureRandom by lazy { SecureRandom() }
}
