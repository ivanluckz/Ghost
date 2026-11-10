package dev.blaise.leonis.mochi.care

import android.content.Context
import android.content.SharedPreferences
import dev.blaise.mochi.care.CareMemory
import dev.blaise.mochi.care.CareSettings
import dev.blaise.mochi.care.NudgeKind

/** Mochi's caretaking settings and what it remembers between checks (prefs "mochi_care"). Nothing secret. */
class CarePrefs(context: Context) {
    private val sp: SharedPreferences = context.applicationContext.getSharedPreferences("mochi_care", Context.MODE_PRIVATE)

    fun isOn(k: NudgeKind): Boolean = sp.getBoolean("on_${k.name}", true)
    fun setOn(k: NudgeKind, on: Boolean) = sp.edit().putBoolean("on_${k.name}", on).apply()

    var bedtimeMin: Int
        get() = sp.getInt("bedtime", 22 * 60 + 30)
        set(v) = sp.edit().putInt("bedtime", v.coerceIn(0, 1439)).apply()

    /** When the screen last went off (wall clock), 0 while it is on or unknown. */
    var screenOffAt: Long
        get() = sp.getLong("screen_off_at", 0L)
        set(v) = sp.edit().putLong("screen_off_at", v).apply()

    val settings: CareSettings
        get() = CareSettings(enabled = NudgeKind.values().filter(::isOn).toSet(), bedtimeMin = bedtimeMin)

    var memory: CareMemory
        get() = CareMemory(
            lastNudgeMs = sp.getLong("m_last", 0L),
            batteryWarnedBelow = sp.getBoolean("m_batt", false),
            storageWarnedDay = sp.getInt("m_storage", 0),
            bedtimeDay = sp.getInt("m_bed", 0),
            morningDay = sp.getInt("m_morning", 0),
            screenHoursNudged = sp.getInt("m_hours", 0),
            screenDay = sp.getInt("m_screen_day", 0),
        )
        set(m) = sp.edit()
            .putLong("m_last", m.lastNudgeMs).putBoolean("m_batt", m.batteryWarnedBelow).putInt("m_storage", m.storageWarnedDay)
            .putInt("m_bed", m.bedtimeDay).putInt("m_morning", m.morningDay).putInt("m_hours", m.screenHoursNudged).putInt("m_screen_day", m.screenDay)
            .apply()
}
