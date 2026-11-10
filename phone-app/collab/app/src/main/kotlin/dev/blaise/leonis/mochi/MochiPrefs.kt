package dev.blaise.leonis.mochi

import android.content.Context
import android.content.SharedPreferences
import dev.blaise.mochi.Hemisphere
import dev.blaise.mochi.Season

enum class BuddySize(val dp: Int) { S(48), M(64), L(84) }

/** Mochi's own settings, plain SharedPreferences ("mochi"). Nothing secret lives here. */
class MochiPrefs(context: Context) {
    private val sp: SharedPreferences = context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    var identity: Identity
        get() = runCatching { Identity.valueOf(sp.getString("identity", "MOCHI")!!) }.getOrDefault(Identity.MOCHI)
        set(v) = sp.edit().putString("identity", v.name).apply()

    var buddyOn: Boolean
        get() = sp.getBoolean("buddy_on", true)
        set(v) = sp.edit().putBoolean("buddy_on", v).apply()

    var mochiOff: Boolean
        get() = sp.getBoolean("mochi_off", false)
        set(v) = sp.edit().putBoolean("mochi_off", v).apply()

    var size: BuddySize
        get() = runCatching { BuddySize.valueOf(sp.getString("size", "M")!!) }.getOrDefault(BuddySize.M)
        set(v) = sp.edit().putString("size", v.name).apply()

    var hiddenUntil: Long
        get() = sp.getLong("hidden_until", 0L)
        set(v) = sp.edit().putLong("hidden_until", v).apply()

    /** The buddy's position as fractions of the screen; null until the user has moved it. */
    var posX: Float?
        get() = if (sp.contains("pos_x")) sp.getFloat("pos_x", 0.92f) else null
        set(v) = sp.edit().apply { if (v == null) remove("pos_x") else putFloat("pos_x", v) }.apply()
    var posY: Float?
        get() = if (sp.contains("pos_y")) sp.getFloat("pos_y", 0.6f) else null
        set(v) = sp.edit().apply { if (v == null) remove("pos_y") else putFloat("pos_y", v) }.apply()

    var hemisphere: Hemisphere
        get() = runCatching { Hemisphere.valueOf(sp.getString("hemisphere", "NORTH")!!) }.getOrDefault(Hemisphere.NORTH)
        set(v) = sp.edit().putString("hemisphere", v.name).apply()

    var pinnedSeason: Season?
        get() = sp.getString("pinned_season", null)?.let { runCatching { Season.valueOf(it) }.getOrNull() }
        set(v) = sp.edit().apply { if (v == null) remove("pinned_season") else putString("pinned_season", v.name) }.apply()

    var quietApps: Set<String>
        get() = sp.getStringSet("quiet_apps", emptySet()) ?: emptySet()
        set(v) = sp.edit().putStringSet("quiet_apps", v).apply()

    /** The spec's fallback ladder for launchers that drop the shortcut on an icon switch. */
    var iconMode: IconMode
        get() = runCatching { IconMode.valueOf(sp.getString("icon_mode", "DAY_NIGHT")!!) }.getOrDefault(IconMode.DAY_NIGHT)
        set(v) = sp.edit().putString("icon_mode", v.name).apply()

    var setupDone: Boolean
        get() = sp.getBoolean("setup_done", false)
        set(v) = sp.edit().putBoolean("setup_done", v).apply()

    /** Coarse location for sunrise/sunset; null means Kigali's fixed times. */
    var lat: Double?
        get() = if (sp.contains("lat")) sp.getFloat("lat", 0f).toDouble() else null
        set(v) = sp.edit().apply { if (v == null) remove("lat") else putFloat("lat", v.toFloat()) }.apply()
    var lon: Double?
        get() = if (sp.contains("lon")) sp.getFloat("lon", 0f).toDouble() else null
        set(v) = sp.edit().apply { if (v == null) remove("lon") else putFloat("lon", v.toFloat()) }.apply()

    companion object {
        private const val PREFS = "mochi"
    }
}
