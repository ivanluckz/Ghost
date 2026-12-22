package com.ghostprime.connector

import android.content.Context
import android.os.Build
import java.util.UUID

// Connection settings + a stable per-install device identity (so this phone is recognizable as a
// named device by the bridge). The id is generated once and persisted.
object Prefs {
    private const val FILE = "ghost_prefs"
    private fun sp(c: Context) = c.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    fun host(c: Context): String = sp(c).getString("host", "") ?: ""
    fun port(c: Context): Int = sp(c).getInt("port", 8731)
    fun token(c: Context): String = sp(c).getString("token", "ghost-local") ?: "ghost-local"

    fun save(c: Context, host: String, port: Int, token: String) {
        sp(c).edit().putString("host", host).putInt("port", port).putString("token", token).apply()
    }

    // The Assistant tab: which AI, its key and model. Keys stay in this app's private storage.
    fun provider(c: Context): String = sp(c).getString("ai_provider", "gemini") ?: "gemini"
    fun aiKey(c: Context, provider: String): String = sp(c).getString("ai_key_$provider", "") ?: ""
    fun aiModel(c: Context, provider: String): String =
        sp(c).getString("ai_model_$provider", null) ?: AiClient.MODELS.getValue(provider).first()

    fun saveAi(c: Context, provider: String, key: String, model: String) {
        sp(c).edit().putString("ai_provider", provider).putString("ai_key_$provider", key).putString("ai_model_$provider", model).apply()
    }

    // Assistant mode: "talk" (reads replies aloud) or "instant" (just does it, never speaks).
    fun instant(c: Context): Boolean = sp(c).getString("ai_style", "talk") == "instant"
    fun saveInstant(c: Context, on: Boolean) = sp(c).edit().putString("ai_style", if (on) "instant" else "talk").apply()

    // The floating ghost over other apps, and where it was left (x, y as shares of the screen).
    fun pet(c: Context): Boolean = sp(c).getBoolean("pet", true)
    fun savePet(c: Context, on: Boolean) = sp(c).edit().putBoolean("pet", on).apply()
    fun petSpot(c: Context): Pair<Float, Float> = sp(c).getFloat("pet_x", 1f) to sp(c).getFloat("pet_y", 0.55f)
    fun savePetSpot(c: Context, x: Float, y: Float) = sp(c).edit().putFloat("pet_x", x).putFloat("pet_y", y).apply()

    // "Hey Ghost". Off until switched on: it keeps the microphone open.
    fun wake(c: Context): Boolean = sp(c).getBoolean("wake_word", false)
    fun saveWake(c: Context, on: Boolean) = sp(c).edit().putBoolean("wake_word", on).apply()

    fun deviceId(c: Context): String {
        val sp = sp(c)
        var id = sp.getString("device_id", null)
        if (id == null) {
            id = "android-" + UUID.randomUUID().toString().substring(0, 8)
            sp.edit().putString("device_id", id).apply()
        }
        return id
    }

    // A friendly name like "Google Pixel 8" (avoids "Google Google Pixel").
    fun deviceName(): String {
        val mk = Build.MANUFACTURER.replaceFirstChar { it.uppercase() }
        val model = Build.MODEL
        return if (model.startsWith(mk, ignoreCase = true)) model else "$mk $model"
    }

    fun brand(): String = Build.MANUFACTURER.replaceFirstChar { it.uppercase() }
}
