package com.ghostprime.connector

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import java.io.InputStream
import java.io.OutputStream
import java.security.Key
import java.security.KeyStoreSpi
import java.security.Provider
import java.security.SecureRandom
import java.security.Security
import java.security.cert.Certificate
import java.security.spec.AlgorithmParameterSpec
import java.util.Collections
import java.util.Date
import javax.crypto.KeyGeneratorSpi
import javax.crypto.SecretKey
import javax.crypto.spec.SecretKeySpec

/** Robolectric has no AndroidKeyStore; this one keeps its keys in memory. What the phone's hardware does can't be tested here. */
class PretendKeyStore : Provider("AndroidKeyStore", 1.0, "for tests") {
    init { put("KeyStore.AndroidKeyStore", Shelf::class.java.name); put("KeyGenerator.AES", Maker::class.java.name) }
    companion object { val keys = HashMap<String, Key>() }

    class Maker : KeyGeneratorSpi() {
        private lateinit var name: String
        override fun engineInit(p: AlgorithmParameterSpec, r: SecureRandom?) { name = (p as KeyGenParameterSpec).keystoreAlias }
        override fun engineInit(r: SecureRandom?) = error("no name")
        override fun engineInit(size: Int, r: SecureRandom?) = error("no name")
        override fun engineGenerateKey(): SecretKey = SecretKeySpec(ByteArray(32).also { SecureRandom().nextBytes(it) }, "AES").also { keys[name] = it }
    }

    class Shelf : KeyStoreSpi() {
        override fun engineLoad(s: InputStream?, p: CharArray?) {}
        override fun engineGetKey(alias: String, p: CharArray?) = keys[alias]
        override fun engineContainsAlias(alias: String) = alias in keys
        override fun engineIsKeyEntry(alias: String) = alias in keys
        override fun engineAliases() = Collections.enumeration(keys.keys)
        override fun engineSize() = keys.size
        override fun engineDeleteEntry(alias: String) { keys.remove(alias) }
        override fun engineGetCertificateChain(alias: String): Array<Certificate>? = null
        override fun engineGetCertificate(alias: String): Certificate? = null
        override fun engineGetCreationDate(alias: String): Date? = null
        override fun engineSetKeyEntry(alias: String, k: Key, p: CharArray?, c: Array<Certificate>?) = error("not used")
        override fun engineSetKeyEntry(alias: String, k: ByteArray, c: Array<Certificate>?) = error("not used")
        override fun engineSetCertificateEntry(alias: String, c: Certificate) = error("not used")
        override fun engineIsCertificateEntry(alias: String) = false
        override fun engineGetCertificateAlias(c: Certificate): String? = null
        override fun engineStore(s: OutputStream?, p: CharArray?) = error("not used")
    }
}

@RunWith(AndroidJUnit4::class)
class VaultTest {
    private val c: Context get() = ApplicationProvider.getApplicationContext()
    private val onDisk get() = c.getSharedPreferences("ghost_prefs", Context.MODE_PRIVATE)
    private fun fresh() = Vault::class.java.getDeclaredField("broken").apply { isAccessible = true }.set(Vault, false)

    @Before fun store() { fresh(); PretendKeyStore.keys.clear(); Security.addProvider(PretendKeyStore()) }
    @After fun noStore() { Security.removeProvider("AndroidKeyStore"); fresh() }

    @Test fun keysAreLockedOnDisk() {
        Prefs.saveAi(c, "gemini", "AIza-secret", "m")
        assertEquals("AIza-secret", Prefs.aiKey(c, "gemini"))
        assertFalse(onDisk.all.toString(), "AIza-secret" in onDisk.all.toString())
        val first = onDisk.getString("ai_key_locked_gemini", "")
        Prefs.saveAi(c, "gemini", "AIza-secret", "m")
        assertTrue("never the same twice", first != onDisk.getString("ai_key_locked_gemini", ""))
        Prefs.saveAi(c, "gemini", "", "m")
        assertEquals("an empty field forgets it", "", Prefs.aiKey(c, "gemini"))
        assertFalse(onDisk.contains("ai_key_locked_gemini"))
    }

    @Test fun aKeyFromAnOlderVersionIsLockedAtTheFirstLook() {
        onDisk.edit().putString("ai_key_anthropic", "sk-ant-old").commit()
        assertEquals("sk-ant-old", Prefs.aiKey(c, "anthropic"))
        assertFalse("sk-ant-old" in onDisk.all.toString())
        assertEquals("and still opens", "sk-ant-old", Prefs.aiKey(c, "anthropic"))
    }

    @Test fun aPhoneWithoutAKeyStoreStillWorks() {
        Security.removeProvider("AndroidKeyStore")
        Prefs.saveAi(c, "gemini", "AIza-open", "m")
        assertEquals("AIza-open", Prefs.aiKey(c, "gemini"))
        fresh()
        Security.addProvider(PretendKeyStore())
        assertEquals("AIza-open", Prefs.aiKey(c, "gemini"))
        assertFalse("locked as soon as it can be", "AIza-open" in onDisk.all.toString())
    }

    @Test fun aLostHardwareKeyAsksAgain() {
        Prefs.saveAi(c, "gemini", "AIza-lost", "m")
        val opened = Vault::class.java.getDeclaredField("opened").apply { isAccessible = true }.get(Vault) as MutableMap<*, *>
        opened.clear() // as after a restart
        PretendKeyStore.keys.clear()
        assertEquals("", Prefs.aiKey(c, "gemini"))
    }
}
