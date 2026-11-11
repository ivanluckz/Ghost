package dev.blaise.ghost

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class SkyClockTest {
    private val k = SunTimes.KIGALI
    @Test fun bands() {
        assertEquals(TimeBand.NIGHT, SkyClock.band(0, k)); assertEquals(TimeBand.NIGHT, SkyClock.band(329, k))
        assertEquals(TimeBand.DAWN, SkyClock.band(330, k)); assertEquals(TimeBand.DAWN, SkyClock.band(389, k))
        assertEquals(TimeBand.DAY, SkyClock.band(390, k)); assertEquals(TimeBand.DAY, SkyClock.band(1064, k))
        assertEquals(TimeBand.DUSK, SkyClock.band(1065, k)); assertEquals(TimeBand.DUSK, SkyClock.band(1124, k))
        assertEquals(TimeBand.NIGHT, SkyClock.band(1125, k)); assertEquals(TimeBand.NIGHT, SkyClock.band(1439, k))
    }
    @Test fun nextChangeIsNextEdgeOrMidnight() {
        assertEquals(330, SkyClock.nextChange(0, k)); assertEquals(1, SkyClock.nextChange(329, k))
        assertEquals(60, SkyClock.nextChange(330, k)); assertEquals(315, SkyClock.nextChange(1125, k))
    }
    @Test fun edgesNearMidnightNeverGoBackwards() {
        val polar = SunTimes(sunriseMin = 10, sunsetMin = 1430)
        for (m in 0 until 1440) assertTrue(SkyClock.nextChange(m, polar) in 1..1440, "minute $m")
        assertEquals(TimeBand.DAWN, SkyClock.band(0, polar)); assertEquals(TimeBand.DUSK, SkyClock.band(1439, polar))
    }
}
