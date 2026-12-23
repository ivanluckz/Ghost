package com.ghostprime.connector

import android.content.Context
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.Mac
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * The line to the laptop. It goes over a Wi-Fi that a whole school may share, and a laptop there can't have a certificate.
 * So everything on it is locked with keys that both ends make from the token in the pairing code; the token itself never
 * goes over it. The other end is pc-app's tools/locked-line.js, which also says what exactly is sent. LineTest opens the
 * same samples as its suite, so that the two can't drift apart.
 */
object Line {
    class Answer(val status: Int, val body: String)

    private val SALT = "Ghost-Prime line 1".toByteArray()
    internal const val TO_LAPTOP = "to the laptop"
    internal const val TO_PHONE = "to the phone"
    private val chance = SecureRandom()
    @Volatile private var session = ByteArray(16) // the laptop says which one counts

    /** Asks the laptop and waits for its answer. What goes wrong on the way is thrown, in plain words. */
    fun ask(c: Context, method: String, path: String, body: JSONObject?, readTimeoutMs: Int, reached: () -> Unit = {}): Answer {
        val token = Prefs.token(c)
        val asked = JSONObject().put("method", method).put("path", path).putOpt("body", body).toString()
        repeat(2) {
            val now = session
            val nonce = nonce()
            val sent = now + lock(key(token, TO_LAPTOP), asked, now, nonce)
            val conn = (URL("http://${Prefs.host(c)}:${Prefs.port(c)}/line").openConnection() as HttpURLConnection).apply {
                connectTimeout = 8000
                readTimeout = readTimeoutMs
                requestMethod = "POST"
                doOutput = true
                setRequestProperty("Content-Type", "application/octet-stream")
                // Android must not send it a second time by itself when a connection breaks: the laptop takes it once.
                setRequestProperty("Connection", "close")
                setFixedLengthStreamingMode(sent.size)
            }
            try {
                conn.connect()
                reached()
                conn.outputStream.use { it.write(sent) }
                val code = conn.responseCode
                val got = (if (code < 400) conn.inputStream else conn.errorStream)?.use { it.readBytes() } ?: ByteArray(0)
                when {
                    code == 200 -> return try {
                        JSONObject(unlock(key(token, TO_PHONE), got, nonce)).run { Answer(getInt("status"), getString("body")) }
                    } catch (_: Exception) {
                        throw IOException("something else on this Wi-Fi answered, not your laptop")
                    }
                    code == 409 && got.size == 16 -> session = got
                    code == 403 && "\"line\"" in String(got) -> throw LaptopApi.HttpError(403, "wrong token: pair again on the Connection tab")
                    else -> throw LaptopApi.HttpError(code, "the laptop app is too old for this (update Ghost-Prime)")
                }
            } finally {
                conn.disconnect()
            }
        }
        throw IOException("the laptop did not let this phone in")
    }

    internal fun nonce() = ByteArray(12).also(chance::nextBytes)

    /** HKDF with SHA-256 (RFC 5869), of which one round is enough for a key of 32 bytes. */
    internal fun key(token: String, way: String) = SecretKeySpec(hmac(hmac(SALT, token.toByteArray()), way.toByteArray() + 1), "AES")
    private fun hmac(key: ByteArray, data: ByteArray): ByteArray =
        Mac.getInstance("HmacSHA256").run { init(SecretKeySpec(key, "HmacSHA256")); doFinal(data) }

    /** The nonce, and the text locked with it. [bound] isn't sent, but has to be the same on the other end. */
    internal fun lock(key: SecretKeySpec, text: String, bound: ByteArray, nonce: ByteArray = nonce()): ByteArray =
        nonce + cipher(Cipher.ENCRYPT_MODE, key, nonce, bound).doFinal(text.toByteArray())

    /** Throws if it was locked with another key, for something else, or changed on the way. */
    internal fun unlock(key: SecretKeySpec, locked: ByteArray, bound: ByteArray): String =
        String(cipher(Cipher.DECRYPT_MODE, key, locked.copyOf(12), bound).doFinal(locked, 12, locked.size - 12))

    private fun cipher(mode: Int, key: SecretKeySpec, nonce: ByteArray, bound: ByteArray) =
        Cipher.getInstance("AES/GCM/NoPadding").apply { init(mode, key, GCMParameterSpec(128, nonce)); updateAAD(bound) }
}
