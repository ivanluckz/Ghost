package dev.blaise.mochi

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class IconPlanTest {
    @Test fun aliasNames() { assertEquals(".icon.AutumnNight", IconPlan.alias(Season.AUTUMN, TimeBand.NIGHT)); assertEquals(".icon.SummerDay", IconPlan.alias(Season.SUMMER, TimeBand.DAY)) }
    @Test fun dawnDuskFoldToDayNight() { assertEquals(TimeBand.DAY, IconPlan.bandForIcon(TimeBand.DAWN)); assertEquals(TimeBand.NIGHT, IconPlan.bandForIcon(TimeBand.DUSK)) }
    @Test fun neverSwitchInForeground() { assertFalse(IconPlan.shouldSwitch(".icon.AutumnNight", ".icon.AutumnDay", appInForeground = true)); assertTrue(IconPlan.shouldSwitch(".icon.AutumnNight", ".icon.AutumnDay", appInForeground = false)); assertFalse(IconPlan.shouldSwitch(".icon.AutumnDay", ".icon.AutumnDay", appInForeground = false)) }
}
