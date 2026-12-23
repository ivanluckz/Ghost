package com.ghostprime.connector

import android.content.Context
import android.os.Build
import org.json.JSONArray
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

    // The link to the laptop was switched on, by pairing or with Start connector. Until Stop it comes back by itself.
    fun link(c: Context): Boolean = sp(c).getBoolean("link", false)
    fun saveLink(c: Context, on: Boolean) = sp(c).edit().putBoolean("link", on).apply()

    // The Assistant tab: which AI, its key and model. Keys stay in this app's private storage, locked (Vault).
    fun provider(c: Context): String = sp(c).getString("ai_provider", "gemini") ?: "gemini"
    fun aiKey(c: Context, provider: String): String {
        val sp = sp(c)
        sp.getString("ai_key_locked_$provider", null)?.let { return Vault.unlock(it) }
        // Saved in the open by version 1.9 or older: locked now.
        val key = sp.getString("ai_key_$provider", "") ?: ""
        if (key.isNotEmpty()) Vault.lock(key)?.let { sp.edit().putString("ai_key_locked_$provider", it).remove("ai_key_$provider").apply() }
        return key
    }
    fun aiModel(c: Context, provider: String): String =
        sp(c).getString("ai_model_$provider", null) ?: Models.first(provider) // an Azure deployment has whatever name its owner gave it
    /** Where the user's own Azure resource is called; empty for everyone else. */
    fun aiBase(c: Context, provider: String): String = sp(c).getString("ai_base_$provider", "") ?: ""

    fun saveAi(c: Context, provider: String, key: String, model: String, base: String = "") {
        val locked = if (key.isEmpty()) null else Vault.lock(key)
        sp(c).edit().putString("ai_provider", provider).putString("ai_model_$provider", model).putString("ai_base_$provider", base)
            .putString("ai_key_locked_$provider", locked).putString("ai_key_$provider", if (locked == null) key else null).apply() // null takes it out
    }

    /** Another model of the same AI. The key stays as it is. */
    fun saveModel(c: Context, provider: String, model: String) = sp(c).edit().putString("ai_model_$provider", model).apply()

    // What Models last heard that a key can use, as JSON.
    fun models(c: Context, provider: String): String = sp(c).getString("ai_models_$provider", null) ?: "[]"
    fun saveModels(c: Context, provider: String, all: String) = sp(c).edit().putString("ai_models_$provider", all).apply()

    // Assistant mode: "talk" (reads replies aloud) or "instant" (just does it, never speaks).
    fun instant(c: Context): Boolean = sp(c).getString("ai_style", "talk") == "instant"
    fun saveInstant(c: Context, on: Boolean) = sp(c).edit().putString("ai_style", if (on) "instant" else "talk").apply()

    // What the Assistant is at, and what comes after it. Empty when nothing runs: whatever is here at the start was cut off.
    fun tasks(c: Context): List<String> = JSONArray(sp(c).getString("tasks", null) ?: "[]").let { a -> List(a.length()) { a.getString(it) } }
    fun saveTasks(c: Context, tasks: List<String>) = sp(c).edit().putString("tasks", JSONArray(tasks).toString()).apply()

    // The language spoken to Ghost-Prime, such as "rw-RW". Empty: the phone's own.
    fun spoken(c: Context): String = sp(c).getString("spoken", "") ?: ""
    fun saveSpoken(c: Context, tag: String) = sp(c).edit().putString("spoken", tag).apply()

    // The floating ghost over other apps, and where it was left (x, y as shares of the screen).
    fun pet(c: Context): Boolean = sp(c).getBoolean("pet", true)
    fun savePet(c: Context, on: Boolean) = sp(c).edit().putBoolean("pet", on).apply()
    fun petSpot(c: Context): Pair<Float, Float> = sp(c).getFloat("pet_x", 1f) to sp(c).getFloat("pet_y", 0.55f)
    fun savePetSpot(c: Context, x: Float, y: Float) = sp(c).edit().putFloat("pet_x", x).putFloat("pet_y", y).apply()

    // "Hey Ghost". Off until switched on: it keeps the microphone open.
    fun wake(c: Context): Boolean = sp(c).getBoolean("wake_word", false)
    fun saveWake(c: Context, on: Boolean) = sp(c).edit().putBoolean("wake_word", on).apply()

    // The setting "Liquid glass": auto, full, frosted or solid (Glass.kt).
    fun glass(c: Context): String = sp(c).getString("glass", "auto") ?: "auto"
    fun saveGlass(c: Context, quality: String) = sp(c).edit().putString("glass", quality).remove("glass_auto").remove("glass_died").apply()
    /** It went off by itself because the app had died of it ([Trial]), and whether the user has been told. Null when it didn't. */
    fun glassDied(c: Context): Boolean? = sp(c).run { if (contains("glass_died")) getBoolean("glass_died", false) else null }
    fun saveGlassDied(c: Context, told: Boolean) = sp(c).edit().putBoolean("glass_died", told).apply()
    /** What Auto came down to because more was too slow on this phone. A new version of the app gets a new chance. */
    fun glassAuto(c: Context): GlassTier? = sp(c).getString("glass_auto", null)?.split(':')?.takeIf { it[0] == version(c) }?.let { (_, t) -> GlassTier.entries.firstOrNull { it.name == t } }
    fun saveGlassAuto(c: Context, tier: GlassTier) = sp(c).edit().putString("glass_auto", "${version(c)}:$tier").apply()
    private fun version(c: Context) = c.packageManager.getPackageInfo(c.packageName, 0).longVersionCode.toString()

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
