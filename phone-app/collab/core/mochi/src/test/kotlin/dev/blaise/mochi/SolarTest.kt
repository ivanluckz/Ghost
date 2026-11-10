package dev.blaise.mochi

import kotlin.test.Test
import kotlin.test.assertTrue

class SolarTest {
    @Test fun kigaliJune() { // Kigali -1.95, 30.06, UTC+2, 21 June: sunrise ≈ 06:02, sunset ≈ 18:10
        val s = Solar.sunTimes(-1.95, 30.06, dayOfYear = 172, year = 2026, utcOffsetMin = 120)
        assertTrue(s.sunriseMin in 355..370, "sunrise ${s.sunriseMin}"); assertTrue(s.sunsetMin in 1078..1096, "sunset ${s.sunsetMin}")
    }
    @Test fun londonDecember() { // 51.5, -0.12, UTC+0, 21 Dec: sunrise ≈ 08:04, sunset ≈ 15:53
        val s = Solar.sunTimes(51.5, -0.12, dayOfYear = 355, year = 2026, utcOffsetMin = 0)
        assertTrue(s.sunriseMin in 478..490, "sunrise ${s.sunriseMin}"); assertTrue(s.sunsetMin in 947..960, "sunset ${s.sunsetMin}")
    }
}
