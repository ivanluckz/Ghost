package dev.blaise.mochi.ghost

import dev.blaise.mochi.Mood
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class GhostTest {
    @Test fun nightAndDayDifferAndAccentIsCrimsonThenRose() {
        assertTrue(GpPalette.NIGHT.bg0 != GpPalette.DAY.bg0)
        assertEquals(0xFFE0102F, GpPalette.NIGHT.accent)   // crimson
        assertEquals(0xFF927379, GpPalette.DAY.accent)     // rose
        // night is dark, day is light (red channel of bg0)
        assertTrue((GpPalette.NIGHT.bg0 shr 16 and 0xFF) < 0x40)
        assertTrue((GpPalette.DAY.bg0 shr 16 and 0xFF) > 0xC0)
    }

    @Test fun ghostBlinksAndWorks() {
        val a = GhostAnim(blinkEveryS = 2.0)
        assertTrue(!a.pose(1.0).blink)
        assertTrue(a.pose(2.05).blink)
        a.set(Mood.DRIVING, 0.0)
        assertTrue(a.isActive(30.0))          // working moods stay active
        assertEquals(1f, a.pose(1.0).ring)    // the driving ring is on
        a.set(Mood.SLEEPY, 0.0)
        assertTrue(a.pose(1.0).eyeOpen < 0.3f)
    }

    @Test fun floatBobStaysSmall() {
        val a = GhostAnim()
        var t = 0.0
        while (t < 8.0) { assertTrue(kotlin.math.abs(a.pose(t).bob) < 0.2f); t += 0.1 }
    }
}
