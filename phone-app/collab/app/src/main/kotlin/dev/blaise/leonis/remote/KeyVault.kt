package dev.blaise.leonis.remote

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

/**
 * The phone's relay persistence, framework APIs only. The session keys and topics are wrapped
 * by an AndroidKeyStore AES-256-GCM key (it never leaves the keystore) and the wrapped blob sits
 * in SharedPreferences; the rest (seqs, ntfy id, skew, chips, budget) is plain JSON beside it.
 * The code key and the ephemeral private key are never written: they live in memory until `welcome`.
 */
class KeyVault(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
    private var lastSession: DirectionKeys? = null
    private var lastJson: String? = null

    fun load(): Persisted {
        val session = prefs.getString(KEY_SESSION, null)?.let { blob ->
            try {
                DirectionKeys.fromBytes(unwrap(blob))
            } catch (e: Exception) {
                Log.w(TAG, "relay: stored session keys could not be unwrapped (${e.javaClass.simpleName}); pair again")
                null
            }
        }
        lastSession = session
        lastJson = prefs.getString(KEY_STATE, null)
        return Persisted.fromJson(lastJson, session)
    }

    fun save(p: Persisted) {
        val json = p.toJson()
        val edit = prefs.edit()
        var changed = false
        if (json != lastJson) {
            edit.putString(KEY_STATE, json)
            changed = true
        }
        if (p.session != lastSession) {
            val s = p.session
            if (s == null) edit.remove(KEY_SESSION) else edit.putString(KEY_SESSION, wrap(s.toBytes()))
            changed = true
        }
        // commit, not apply: an outbound seq must be on disk before its message is published.
        if (changed && edit.commit()) {
            lastJson = json
            lastSession = p.session
        }
    }

    var stayConnected: Boolean
        get() = prefs.getBoolean(KEY_STAY, false)
        set(v) { prefs.edit().putBoolean(KEY_STAY, v).apply() }

    /** A named secret (Mochi's model key, for example), wrapped by the same keystore key. Null when unset or unreadable. */
    fun secret(name: String): String? = prefs.getString("secret_$name", null)?.let { blob ->
        try { String(unwrap(blob), Charsets.UTF_8) } catch (e: Exception) { Log.w(TAG, "secret $name could not be unwrapped (${e.javaClass.simpleName})"); null }
    }

    fun setSecret(name: String, value: String?) {
        val edit = prefs.edit()
        if (value.isNullOrBlank()) edit.remove("secret_$name") else edit.putString("secret_$name", wrap(value.toByteArray(Charsets.UTF_8)))
        edit.apply()
    }

    private fun wrappingKey(): SecretKey {
        val ks = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        (ks.getKey(ALIAS, null) as? SecretKey)?.let { return it }
        val gen = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE)
        gen.init(
            KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build(),
        )
        return gen.generateKey()
    }

    private fun wrap(plain: ByteArray): String {
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.ENCRYPT_MODE, wrappingKey())                 // the keystore picks the IV
        val iv = c.iv
        val ct = c.doFinal(plain)
        return Base64.encodeToString(byteArrayOf(iv.size.toByte()) + iv + ct, Base64.NO_WRAP)
    }

    private fun unwrap(blob: String): ByteArray {
        val raw = Base64.decode(blob, Base64.NO_WRAP)
        val n = raw[0].toInt()
        val c = Cipher.getInstance("AES/GCM/NoPadding")
        c.init(Cipher.DECRYPT_MODE, wrappingKey(), GCMParameterSpec(128, raw, 1, n))
        return c.doFinal(raw, 1 + n, raw.size - 1 - n)
    }

    companion object {
        private const val TAG = "leonis"
        private const val PREFS = "leonis-relay"
        private const val KEY_STATE = "state"
        private const val KEY_SESSION = "session"
        private const val KEY_STAY = "stay_connected"
        private const val ALIAS = "leonis-relay-wrap"
        private const val ANDROID_KEYSTORE = "AndroidKeyStore"
    }
}
