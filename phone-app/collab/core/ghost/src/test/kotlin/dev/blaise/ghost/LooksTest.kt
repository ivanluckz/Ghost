package dev.blaise.ghost

import kotlin.test.Test
import kotlin.test.assertEquals

class LooksTest {
    @Test fun autumnNightIsTheMockup() { val l = Looks.of(Season.AUTUMN, TimeBand.NIGHT); assertEquals(0x2E2E5C, l.skyTop); assertEquals(0x120F1E, l.skyBottom); assertEquals(Friend.STAR, l.friend) }
    @Test fun dayHasSunNightHasStar() { for (s in Season.values()) { assertEquals(Friend.SUN, Looks.of(s, TimeBand.DAY).friend); assertEquals(Friend.STAR, Looks.of(s, TimeBand.NIGHT).friend) } }
    @Test fun winterDuskHasMoonAndSnow() { val l = Looks.of(Season.WINTER, TimeBand.DUSK); assertEquals(Friend.MOON, l.friend); assertEquals(Extra.SNOW, l.extra); assertEquals(1.15f, l.roundness) }
    @Test fun summerIsFlatterAndWhite() { val l = Looks.of(Season.SUMMER, TimeBand.DAY); assertEquals(0.35f, l.baseFlatness); assertEquals(0xFFFFFF, l.bodyTop) }
    @Test fun dawnIsHalfway() { val d = Looks.of(Season.SUMMER, TimeBand.DAWN); assertEquals(Looks.blend(Looks.of(Season.SUMMER, TimeBand.NIGHT), Looks.of(Season.SUMMER, TimeBand.DAY), 0.5f).skyTop, d.skyTop); assertEquals(0xFF9A2E, d.glow) }
    @Test fun blendLerpsChannels() { assertEquals(0x7F7F7F, Looks.blend(Looks.of(Season.SUMMER, TimeBand.DAY).copy(skyTop = 0x000000), Looks.of(Season.SUMMER, TimeBand.DAY).copy(skyTop = 0xFFFFFF), 0.5f).skyTop) }
}
