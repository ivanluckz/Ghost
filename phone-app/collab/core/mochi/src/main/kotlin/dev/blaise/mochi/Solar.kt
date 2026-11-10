package dev.blaise.mochi

import kotlin.math.PI
import kotlin.math.acos
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.tan

/** Sunrise and sunset from the NOAA solar calculator's simplified equations (accurate to a minute or two). */
object Solar {
    private const val ZENITH_DEG = 90.833

    fun sunTimes(lat: Double, lon: Double, dayOfYear: Int, year: Int, utcOffsetMin: Int): SunTimes {
        val days = if (year % 4 == 0 && (year % 100 != 0 || year % 400 == 0)) 366.0 else 365.0
        val g = 2 * PI / days * (dayOfYear - 1 + (12 - 12) / 24.0)
        val eqTime = 229.18 * (0.000075 + 0.001868 * cos(g) - 0.032077 * sin(g) - 0.014615 * cos(2 * g) - 0.040849 * sin(2 * g))
        val decl = 0.006918 - 0.399912 * cos(g) + 0.070257 * sin(g) - 0.006758 * cos(2 * g) + 0.000907 * sin(2 * g) - 0.002697 * cos(3 * g) + 0.00148 * sin(3 * g)
        val latR = Math.toRadians(lat)
        val arg = cos(Math.toRadians(ZENITH_DEG)) / (cos(latR) * cos(decl)) - tan(latR) * tan(decl)
        if (arg < -1 || arg > 1) return SunTimes.KIGALI // polar day or night: no sunrise today
        val ha = Math.toDegrees(acos(arg))
        val sunrise = 720 - 4 * (lon + ha) - eqTime + utcOffsetMin
        val sunset = 720 - 4 * (lon - ha) - eqTime + utcOffsetMin
        return SunTimes(sunrise.roundToInt().mod(1440), sunset.roundToInt().mod(1440))
    }
}
