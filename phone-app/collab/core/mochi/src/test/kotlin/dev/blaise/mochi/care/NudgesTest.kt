package dev.blaise.mochi.care

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class NudgesTest {
    private val s = CareSettings()
    private val day = 20261108
    private fun inputs(min: Int = 12 * 60, pct: Int = 80, charging: Boolean = false, free: Long = 10_000_000_000, screen: Int? = 60, unlocked: Boolean = false, now: Long = 1_000_000_000L, dayKey: Int = day) =
        CareInputs(now, min, dayKey, pct, charging, free, screen, unlocked)

    @Test fun nothingWhenAllIsWell() { assertNull(Nudges.next(inputs(), s, CareMemory()).first) }

    @Test fun batteryFiresOnceWithHysteresis() {
        var m = CareMemory()
        var t = 1_000_000_000L
        fun step(pct: Int, charging: Boolean = false): Nudge? { t += Nudges.GAP_MS + 1; val (n, m2) = Nudges.next(inputs(pct = pct, charging = charging, now = t), s, m); m = m2; return n }
        assertNull(step(16))
        assertEquals(NudgeKind.BATTERY, step(15)?.kind)
        assertNull(step(14)); assertNull(step(16)); assertNull(step(15))
        assertNull(step(25))                     // re-arms
        assertTrue(step(15)!!.line.contains("15%"))
    }

    @Test fun aLateBedtimeAcrossMidnightIsOneEvening() {
        val late = s.copy(bedtimeMin = 23 * 60 + 45)
        val (n1, m1) = Nudges.next(inputs(min = 23 * 60 + 46), late, CareMemory())
        assertEquals(NudgeKind.BEDTIME, n1?.kind)
        // 00:10 the next day, 24 minutes later and still inside the window: not again.
        assertNull(Nudges.next(inputs(min = 10, dayKey = day + 1, now = 1_000_000_000L + Nudges.GAP_MS + 60_000).copy(yesterdayKey = day), late, m1).first)
        // The next evening still says goodnight.
        assertEquals(NudgeKind.BEDTIME, Nudges.next(inputs(min = 23 * 60 + 46, dayKey = day + 1, now = 1_000_000_000L + 99 * Nudges.GAP_MS), late, m1).first?.kind)
    }

    @Test fun chargingWhileLockedReArms() {
        val m = Nudges.observeBattery(21, charging = true, CareMemory(batteryWarnedBelow = true))
        assertEquals(false, m.batteryWarnedBelow)
        assertEquals(true, Nudges.observeBattery(14, charging = false, CareMemory(batteryWarnedBelow = true)).batteryWarnedBelow)
    }

    @Test fun chargingNeverWarns() { assertNull(Nudges.next(inputs(pct = 5, charging = true), s, CareMemory()).first) }

    @Test fun twentyMinuteGap() {
        val (n1, m1) = Nudges.next(inputs(pct = 10), s, CareMemory())
        assertEquals(NudgeKind.BATTERY, n1?.kind)
        val (n2, _) = Nudges.next(inputs(free = 1_000_000_000, now = 1_000_000_000L + Nudges.GAP_MS - 1), s, m1)
        assertNull(n2)
        val (n3, _) = Nudges.next(inputs(free = 1_000_000_000, now = 1_000_000_000L + Nudges.GAP_MS + 1), s, m1)
        assertEquals(NudgeKind.STORAGE, n3?.kind)
    }

    @Test fun quietHoursBlockAllButBedtime() {
        assertTrue(Nudges.quiet(23 * 60, s)); assertTrue(Nudges.quiet(3 * 60, s)); assertTrue(!Nudges.quiet(12 * 60, s))
        assertNull(Nudges.next(inputs(min = 23 * 60 + 30, pct = 5, free = 1), s, CareMemory(bedtimeDay = day)).first)
        val (n, m) = Nudges.next(inputs(min = 22 * 60 + 31, pct = 5), s, CareMemory())
        assertEquals(NudgeKind.BEDTIME, n?.kind)
        assertEquals(day, m.bedtimeDay)
        assertNull(Nudges.next(inputs(min = 22 * 60 + 40, now = 1_000_000_000L + Nudges.GAP_MS + 5), s, m).first)   // once a day
    }

    @Test fun morningOncePerDayAfterFive() {
        assertNull(Nudges.next(inputs(min = 4 * 60 + 59, unlocked = true), s.copy(wakeMin = 4 * 60), CareMemory()).first)
        val (n, m) = Nudges.next(inputs(min = 7 * 60, unlocked = true), s, CareMemory())
        assertEquals(NudgeKind.MORNING, n?.kind)
        assertNull(Nudges.next(inputs(min = 9 * 60, unlocked = true, now = 1_000_000_000L + 2 * Nudges.GAP_MS), s, m).first)
        assertEquals(NudgeKind.MORNING, Nudges.next(inputs(min = 7 * 60, unlocked = true, dayKey = day + 1, now = 1_000_000_000L + 99 * Nudges.GAP_MS), s, m).first?.kind)
    }

    @Test fun morningCountsFromFiveEvenInQuietHoursButNotAfterNoon() {
        assertEquals(NudgeKind.MORNING, Nudges.next(inputs(min = 5 * 60 + 30, unlocked = true), s, CareMemory()).first?.kind)
        assertNull(Nudges.next(inputs(min = 13 * 60, unlocked = true), s, CareMemory()).first)
        assertNull(Nudges.next(inputs(min = 5 * 60 + 30), s, CareMemory()).first)   // not an unlock
    }

    @Test fun triageOfferAfterThirtyMinutesAwayWithThreeNew() {
        val away = inputs(unlocked = true, min = 14 * 60).copy(awayMinutes = 45, newNotes = 3, triageLine = "3 from WhatsApp")
        val (n, m) = Nudges.next(away, s, CareMemory(morningDay = day))
        assertEquals(Nudge(NudgeKind.TRIAGE, "3 from WhatsApp"), n)
        assertEquals(away.nowMs, m.lastNudgeMs)
        assertNull(Nudges.next(away.copy(awayMinutes = 20), s, CareMemory(morningDay = day)).first)
        assertNull(Nudges.next(away.copy(newNotes = 2), s, CareMemory(morningDay = day)).first)
        assertNull(Nudges.next(away.copy(unlockedNow = false), s, CareMemory(morningDay = day)).first)
        assertNull(Nudges.next(away, s.copy(enabled = NudgeKind.values().toSet() - NudgeKind.TRIAGE), CareMemory(morningDay = day)).first)
    }

    @Test fun storageOncePerDay() {
        val (n, m) = Nudges.next(inputs(free = 1_500_000_000), s, CareMemory())
        assertTrue(n!!.line.contains("1.5 GB"))
        assertNull(Nudges.next(inputs(free = 1_500_000_000, now = 1_000_000_000L + 2 * Nudges.GAP_MS), s, m).first)
    }

    @Test fun screenTimeOncePerHourAfterThree() {
        assertNull(Nudges.next(inputs(screen = 179), s, CareMemory()).first)
        val (n, m) = Nudges.next(inputs(screen = 185), s, CareMemory())
        assertTrue(n!!.line.contains("3 hours"))
        assertNull(Nudges.next(inputs(screen = 230, now = 1_000_000_000L + 2 * Nudges.GAP_MS), s, m).first)
        assertTrue(Nudges.next(inputs(screen = 245, now = 1_000_000_000L + 3 * Nudges.GAP_MS), s, m).first!!.line.contains("4 hours"))
        assertNull(Nudges.next(inputs(screen = null), s, CareMemory()).first)
    }

    @Test fun clockBackwardsCountsAsJustNudged() {
        val (n, m) = Nudges.next(inputs(pct = 10, now = 500L), s, CareMemory(lastNudgeMs = 9_000_000_000L))
        assertNull(n); assertEquals(500L, m.lastNudgeMs)
    }

    @Test fun disabledKindsNeverFire() { assertNull(Nudges.next(inputs(pct = 5), s.copy(enabled = setOf(NudgeKind.BEDTIME)), CareMemory()).first) }
}
