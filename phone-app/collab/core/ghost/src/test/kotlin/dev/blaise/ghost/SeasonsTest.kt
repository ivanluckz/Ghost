package dev.blaise.ghost

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class SeasonsTest {
    @Test fun calendarNorth() {
        assertEquals(Season.SPRING, Seasons.of(3)); assertEquals(Season.SPRING, Seasons.of(5))
        assertEquals(Season.SUMMER, Seasons.of(6)); assertEquals(Season.SUMMER, Seasons.of(8))
        assertEquals(Season.AUTUMN, Seasons.of(9)); assertEquals(Season.AUTUMN, Seasons.of(11))
        assertEquals(Season.WINTER, Seasons.of(12)); assertEquals(Season.WINTER, Seasons.of(1)); assertEquals(Season.WINTER, Seasons.of(2))
    }
    @Test fun southFlips() { assertEquals(Season.WINTER, Seasons.of(7, Hemisphere.SOUTH)); assertEquals(Season.SUMMER, Seasons.of(1, Hemisphere.SOUTH)) }
    @Test fun pinnedWins() { assertEquals(Season.SUMMER, Seasons.of(12, Hemisphere.SOUTH, pinned = Season.SUMMER)) }
    @Test fun badMonthThrows() { assertFailsWith<IllegalArgumentException> { Seasons.of(13) } }
}
