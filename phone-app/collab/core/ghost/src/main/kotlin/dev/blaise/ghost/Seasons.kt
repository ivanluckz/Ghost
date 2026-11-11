package dev.blaise.ghost

enum class Season { SPRING, SUMMER, AUTUMN, WINTER }

enum class Hemisphere { NORTH, SOUTH }

/** Calendar seasons (spring Mar–May, summer Jun–Aug, autumn Sep–Nov, winter Dec–Feb); the south is shifted by two. */
object Seasons {
    fun of(month: Int, hemisphere: Hemisphere = Hemisphere.NORTH, pinned: Season? = null): Season {
        require(month in 1..12) { "month must be 1..12, was $month" }
        pinned?.let { return it }
        val north = when (month) {
            3, 4, 5 -> Season.SPRING
            6, 7, 8 -> Season.SUMMER
            9, 10, 11 -> Season.AUTUMN
            else -> Season.WINTER
        }
        return if (hemisphere == Hemisphere.NORTH) north else Season.values()[(north.ordinal + 2) % 4]
    }
}
