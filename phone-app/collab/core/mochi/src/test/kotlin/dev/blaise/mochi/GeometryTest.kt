package dev.blaise.mochi

import kotlin.test.Test
import kotlin.test.assertEquals

class GeometryTest {
    @Test fun twinkleSilhouette() { assertEquals(5, Geometry.puffs.size); assertEquals(Puff(256f, 276f, 116f), Geometry.puffs[0]); assertEquals(Pt(376f, 156f), Geometry.star) }
    @Test fun winterIsRounderSummerFlatter() {
        val w = Geometry.scaled(Geometry.puffs, Looks.of(Season.WINTER, TimeBand.DAY)); assertEquals(116f * 1.15f, w[0].r, 1e-3f)
        val s = Geometry.scaled(Geometry.puffs, Looks.of(Season.SUMMER, TimeBand.DAY)); assertEquals(276f + 0.35f * 20f, s[0].cy, 1e-3f)
    }
    @Test fun starHasTenPointsStartingAtTop() { val p = Geometry.starPath(0f, 0f, 30f, 14f); assertEquals(10, p.size); assertEquals(Pt(0f, -30f), p[0]) }
}
