package dev.blaise.mochi

enum class TimeBand { DAWN, DAY, DUSK, NIGHT }

/** Sunrise and sunset as minutes after local midnight. */
data class SunTimes(val sunriseMin: Int, val sunsetMin: Int) {
    companion object {
        /** Kigali sits almost on the equator: 06:00 / 18:15 all year, the fallback when there is no location. */
        val KIGALI = SunTimes(360, 1095)
    }
}

/** The four bands of the day: an hour around sunrise is dawn, an hour around sunset is dusk. */
object SkyClock {
    const val HALF_WINDOW_MIN = 30
    private const val DAY_MIN = 1440

    private fun edges(sun: SunTimes): IntArray = intArrayOf(
        (sun.sunriseMin - HALF_WINDOW_MIN).coerceIn(0, DAY_MIN),
        (sun.sunriseMin + HALF_WINDOW_MIN).coerceIn(0, DAY_MIN),
        (sun.sunsetMin - HALF_WINDOW_MIN).coerceIn(0, DAY_MIN),
        (sun.sunsetMin + HALF_WINDOW_MIN).coerceIn(0, DAY_MIN),
    )

    fun band(minuteOfDay: Int, sun: SunTimes): TimeBand {
        val (dawnStart, dawnEnd, duskStart, duskEnd) = edges(sun).toList()
        return when {
            minuteOfDay in dawnStart until dawnEnd -> TimeBand.DAWN
            minuteOfDay in duskStart until duskEnd -> TimeBand.DUSK
            minuteOfDay in dawnEnd until duskStart -> TimeBand.DAY
            else -> TimeBand.NIGHT
        }
    }

    /** Minutes until the next band edge or midnight, whichever comes first; always at least 1. */
    fun nextChange(minuteOfDay: Int, sun: SunTimes): Int {
        val next = (edges(sun).toList() + DAY_MIN).filter { it > minuteOfDay }.min()
        return (next - minuteOfDay).coerceAtLeast(1)
    }
}
