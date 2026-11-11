package dev.blaise.ghost.care

import java.util.Locale

/** The things Ghost may speak up about on its own (spec §6). */
enum class NudgeKind { BATTERY, STORAGE, BEDTIME, SCREEN_TIME, MORNING, TRIAGE }

/** A snapshot of the phone when something happened (battery change, unlock, screen on, the bedtime alarm). */
data class CareInputs(
    val nowMs: Long,
    val minuteOfDay: Int,
    /** yyyymmdd of the local day. */
    val dayKey: Int,
    val batteryPct: Int,
    val charging: Boolean,
    val freeBytes: Long,
    /** Minutes of screen use today, or null without Usage access. */
    val screenOnMinutesToday: Int?,
    /** True when this check was triggered by an unlock. */
    val unlockedNow: Boolean,
    /** Minutes the screen was off before this unlock, when known. */
    val awayMinutes: Int? = null,
    /** Notifications that arrived while the screen was off (already filtered by Triage.relevant). */
    val newNotes: Int = 0,
    /** Triage.offerLine for the shade, or null. */
    val triageLine: String? = null,
    /** yyyymmdd of yesterday, so a bedtime window that crosses midnight counts as one evening. */
    val yesterdayKey: Int = dayKey - 1,
)

data class CareSettings(
    val enabled: Set<NudgeKind> = NudgeKind.values().toSet(),
    val bedtimeMin: Int = 22 * 60 + 30,
    val wakeMin: Int = 6 * 60 + 30,
)

/** What Ghost remembers between checks so nothing repeats. */
data class CareMemory(
    val lastNudgeMs: Long = 0,
    val batteryWarnedBelow: Boolean = false,
    val storageWarnedDay: Int = 0,
    val bedtimeDay: Int = 0,
    val morningDay: Int = 0,
    val screenHoursNudged: Int = 0,
    val screenDay: Int = 0,
)

/** One line Ghost says. MORNING comes with an empty line: the app fills in the counts. */
data class Nudge(val kind: NudgeKind, val line: String)

object Nudges {
    const val GAP_MS = 20 * 60_000L
    const val LOW_BATTERY = 15
    const val BATTERY_REARM = 25
    const val LOW_STORAGE = 2_000_000_000L
    const val SCREEN_START_MIN = 180
    const val MORNING_FROM_MIN = 5 * 60
    const val MORNING_UNTIL_MIN = 12 * 60
    const val AWAY_MIN = 30
    private const val BEDTIME_WINDOW_MIN = 30

    /** Bedtime up to wake time, across midnight. */
    fun quiet(minuteOfDay: Int, s: CareSettings): Boolean =
        if (s.bedtimeMin <= s.wakeMin) minuteOfDay in s.bedtimeMin until s.wakeMin
        else minuteOfDay >= s.bedtimeMin || minuteOfDay < s.wakeMin

    /** Bookkeeping that must happen even when Ghost can't speak (screen off, locked): charging re-arms the warning. */
    fun observeBattery(pct: Int, charging: Boolean, m: CareMemory): CareMemory =
        if (m.batteryWarnedBelow && (charging || pct >= BATTERY_REARM)) m.copy(batteryWarnedBelow = false) else m

    fun next(i: CareInputs, s: CareSettings, m0: CareMemory): Pair<Nudge?, CareMemory> {
        // Bookkeeping that happens whether or not anything is said.
        var m = observeBattery(i.batteryPct, i.charging, m0)
        if (m.screenDay != i.dayKey) m = m.copy(screenDay = i.dayKey, screenHoursNudged = 0)
        if (i.nowMs < m.lastNudgeMs) return null to m.copy(lastNudgeMs = i.nowMs)   // the clock went backwards
        if (m.lastNudgeMs != 0L && i.nowMs - m.lastNudgeMs < GAP_MS) return null to m

        fun on(k: NudgeKind) = k in s.enabled
        fun fire(n: Nudge, mm: CareMemory) = n to mm.copy(lastNudgeMs = i.nowMs)

        val inBedWindow = minutesAfter(s.bedtimeMin, i.minuteOfDay) in 0 until BEDTIME_WINDOW_MIN
        val evening = if (i.minuteOfDay < s.bedtimeMin) i.yesterdayKey else i.dayKey   // past midnight: still last night
        if (on(NudgeKind.BEDTIME) && inBedWindow && m.bedtimeDay != evening)
            return fire(Nudge(NudgeKind.BEDTIME, "It's getting late. Goodnight from Ghost, rest well."), m.copy(bedtimeDay = evening))
        // The first unlock of the morning is the person's own doing, so it may speak before wake time.
        if (on(NudgeKind.MORNING) && i.unlockedNow && i.minuteOfDay in MORNING_FROM_MIN until MORNING_UNTIL_MIN && m.morningDay != i.dayKey)
            return fire(Nudge(NudgeKind.MORNING, ""), m.copy(morningDay = i.dayKey))
        if (quiet(i.minuteOfDay, s)) return null to m

        if (on(NudgeKind.BATTERY) && i.batteryPct <= LOW_BATTERY && !i.charging && !m.batteryWarnedBelow)
            return fire(Nudge(NudgeKind.BATTERY, "I'm at ${i.batteryPct}%. Plug me in?"), m.copy(batteryWarnedBelow = true))
        val line = i.triageLine
        if (on(NudgeKind.TRIAGE) && i.unlockedNow && (i.awayMinutes ?: 0) >= AWAY_MIN && i.newNotes >= Triage.MIN_OFFER && line != null)
            return fire(Nudge(NudgeKind.TRIAGE, line), m)
        if (on(NudgeKind.STORAGE) && i.freeBytes < LOW_STORAGE && m.storageWarnedDay != i.dayKey) {
            val gb = String.format(Locale.ROOT, "%.1f", i.freeBytes.coerceAtLeast(0) / 1e9)
            return fire(Nudge(NudgeKind.STORAGE, "Space is running low ($gb GB free). Shall I open Storage?"), m.copy(storageWarnedDay = i.dayKey))
        }
        val minutes = i.screenOnMinutesToday
        if (on(NudgeKind.SCREEN_TIME) && minutes != null && minutes >= SCREEN_START_MIN && minutes / 60 > m.screenHoursNudged) {
            val h = minutes / 60
            return fire(Nudge(NudgeKind.SCREEN_TIME, "That's $h hours on the screen today. A little break?"), m.copy(screenHoursNudged = h))
        }
        return null to m
    }

    private fun minutesAfter(start: Int, now: Int) = ((now - start) % 1440 + 1440) % 1440
}
