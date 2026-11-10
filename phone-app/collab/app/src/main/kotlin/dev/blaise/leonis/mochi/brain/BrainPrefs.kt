package dev.blaise.leonis.mochi.brain

import android.content.Context
import dev.blaise.leonis.remote.KeyVault

/** Mochi's brain settings: which model, whether it speaks, and the key (kept in the keystore-wrapped vault). */
class BrainPrefs(context: Context) {
    private val sp = context.applicationContext.getSharedPreferences("mochi", Context.MODE_PRIVATE)
    private val vault = KeyVault(context)

    var model: String
        get() = sp.getString("brain_model", DEFAULT_MODEL) ?: DEFAULT_MODEL
        set(v) = sp.edit().putString("brain_model", v).apply()

    var voiceOut: Boolean
        get() = sp.getBoolean("brain_voice_out", false)
        set(v) = sp.edit().putBoolean("brain_voice_out", v).apply()

    val key: String? get() = vault.secret(SECRET)
    fun setKey(v: String?) = vault.setSecret(SECRET, v?.trim())
    val hasKey: Boolean get() = !key.isNullOrBlank()

    companion object {
        const val DEFAULT_MODEL = "gemini-3.5-flash-lite"
        val MODELS = listOf("gemini-3.5-flash-lite", "gemini-3.6-flash", "gemini-3.8-flash", "gemini-3.1-flash-lite")
        private const val SECRET = "gemini"
    }
}
