package dev.blaise.ghost

import kotlin.math.abs
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class MoodsTest {
    @Test fun idleBreathes() { val a = MoodAnimator(); assertEquals(1.0f, a.pose(0.0).breath, 1e-4f); assertEquals(1.03f, a.pose(1.2).breath, 1e-3f); assertEquals(0.97f, a.pose(3.6).breath, 1e-3f) }
    @Test fun listeningPerksUp() { val a = MoodAnimator(); a.set(Mood.LISTENING, 0.0); val p = a.pose(2.0); assertEquals(0.14f, p.lift); assertEquals(0.16f, p.lean); assertEquals(1.2f, p.eyeOpen) }
    @Test fun doneWobbleDies() { val a = MoodAnimator(); a.set(Mood.DONE, 10.0); assertTrue(abs(a.pose(10.1).tilt) > 0.05f); assertTrue(abs(a.pose(12.0).tilt) < 0.01f); assertEquals(1.35f, a.pose(10.5).mouth) }
    @Test fun worriedFace() { val a = MoodAnimator(); a.set(Mood.WORRIED, 0.0); val p = a.pose(0.5); assertEquals(-0.8f, p.mouth); assertEquals(0.28f, p.glow) }
    @Test fun blinks() { val a = MoodAnimator(blinkEveryS = 2.0); assertFalse(a.pose(1.0).blink); assertTrue(a.pose(2.05).blink); assertFalse(a.pose(2.2).blink) }
    @Test fun activeForOneSecondAfterChange() { val a = MoodAnimator(); a.set(Mood.WORRIED, 5.0); assertTrue(a.isActive(5.5)); assertFalse(a.isActive(6.1)); assertEquals(3, a.idleFps); assertEquals(60, a.activeFps) }
    @Test fun workingMoodsStayActiveAndShowIt() {
        val a = MoodAnimator(); a.set(Mood.THINKING, 0.0)
        assertTrue(a.isActive(30.0)); assertEquals(3, a.pose(2.0).motes); assertTrue(a.pose(2.0).gazeY < 0f)
        a.set(Mood.DRIVING, 0.0); assertTrue(a.pose(1.0).gazeY > 0f)
    }
    @Test fun doneHopsAndSparklesOnce() {
        val a = MoodAnimator(); a.set(Mood.DONE, 0.0)
        assertTrue(a.pose(0.3).lift > 0.03f); assertTrue(a.pose(0.3).burst in 0f..1f)
        assertEquals(-1f, a.pose(1.5).burst); assertEquals(0f, a.pose(1.5).lift)
        val p = a.pose(0.3); assertEquals(1f, p.squashX * p.squashY, 0.001f)
    }
}
