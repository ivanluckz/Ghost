package dev.blaise.leonis.mochi

import android.content.Context
import dev.blaise.leonis.mochi.care.CarePrefs
import dev.blaise.mochi.Looks
import dev.blaise.mochi.care.NudgeKind
import dev.blaise.mochi.care.Nudges
import dev.blaise.mochi.MochiLook
import dev.blaise.mochi.Season
import dev.blaise.mochi.Seasons
import dev.blaise.mochi.SkyClock
import dev.blaise.mochi.Solar
import dev.blaise.mochi.SunTimes
import dev.blaise.mochi.TimeBand
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

/** What the sky looks like right now: season from the calendar and the prefs, band from the sun. */
object SkyState {
    fun look(context: Context, nowMs: Long = System.currentTimeMillis()): MochiLook =
        Looks.of(season(context, nowMs), band(context, nowMs))

    fun season(context: Context, nowMs: Long = System.currentTimeMillis()): Season {
        val p = MochiPrefs(context)
        return Seasons.of(at(nowMs).monthValue, p.hemisphere, p.pinnedSeason)
    }

    /** At bedtime the sky goes to night early (design §6), until wake time. */
    fun band(context: Context, nowMs: Long = System.currentTimeMillis()): TimeBand {
        val minute = minuteOfDay(nowMs)
        val care = CarePrefs(context)
        if (care.isOn(NudgeKind.BEDTIME) && Nudges.quiet(minute, care.settings)) return TimeBand.NIGHT
        return SkyClock.band(minute, sun(context, nowMs))
    }

    /** Minutes until the look next changes (a band edge, bedtime or wake time, or midnight). */
    fun minutesToNextChange(context: Context, nowMs: Long = System.currentTimeMillis()): Int {
        val minute = minuteOfDay(nowMs)
        val s = CarePrefs(context).settings
        val toEdge = listOf(s.bedtimeMin, s.wakeMin).map { ((it - minute) % 1440 + 1440) % 1440 }.filter { it > 0 }
        return (toEdge + SkyClock.nextChange(minute, sun(context, nowMs))).min()
    }

    fun sun(context: Context, nowMs: Long = System.currentTimeMillis()): SunTimes {
        val p = MochiPrefs(context)
        val lat = p.lat
        val lon = p.lon
        if (lat == null || lon == null) return SunTimes.KIGALI
        val t = at(nowMs)
        return Solar.sunTimes(lat, lon, t.dayOfYear, t.year, t.offset.totalSeconds / 60)
    }

    fun minuteOfDay(nowMs: Long): Int = at(nowMs).let { it.hour * 60 + it.minute }

    private fun at(nowMs: Long): ZonedDateTime = Instant.ofEpochMilli(nowMs).atZone(ZoneId.systemDefault())
}
