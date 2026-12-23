package com.ghostprime.connector

import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Locks the AI keys with a key that Android keeps in the phone's own hardware and never hands out: a copied settings file
 * is of no use anywhere else. It needs no fingerprint, because "Hey Ghost" answers on a locked phone too.
 */
object Vault {
    private const val STORE = "AndroidKeyStore"
    private const val NAME = "ghost_ai_keys"
    private const val WAY = "AES/GCM/NoPadding"

    private val opened = ConcurrentHashMap<String, String>() // the hardware takes its time, and the header asks again and again
    @Volatile private var broken = false // some phones' key store fails: not asked again until the app restarts

    private fun key(): SecretKey {
        (KeyStore.getInstance(STORE).apply { load(null) }.getKey(NAME, null) as? SecretKey)?.let { return it }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE).apply {
            init(KeyGenParameterSpec.Builder(NAME, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build())
        }.generateKey()
    }

    /** Null when this phone can't: the caller then keeps the words as they are, in the app's private storage. */
    fun lock(words: String): String? = if (broken) null else runCatching {
        val c = Cipher.getInstance(WAY).apply { init(Cipher.ENCRYPT_MODE, key()) }
        val sealed = c.doFinal(words.toByteArray())
        val locked = Base64.encodeToString(byteArrayOf(c.iv.size.toByte()) + c.iv + sealed, Base64.NO_WRAP)
        check(unlock(locked) == words) // seen on some phones: it locks, and can't open it again
        locked
    }.onFailure { broken = true }.getOrNull()

    /** Empty when it can't be opened, so the app asks for the key again. */
    fun unlock(locked: String): String = opened[locked] ?: runCatching {
        val all = Base64.decode(locked, Base64.NO_WRAP)
        val n = all[0].toInt()
        val c = Cipher.getInstance(WAY).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, all, 1, n)) }
        String(c.doFinal(all, 1 + n, all.size - 1 - n)).also { opened[locked] = it }
    }.getOrDefault("")
}
