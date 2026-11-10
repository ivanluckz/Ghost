package dev.blaise.mochi.motion

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class LifeTest {
    private fun settle(l: Life, from: Double, seconds: Double): Life.Out { var t = from; var o = l.frame(t); while (t < from + seconds) { t += 1.0 / 60; o = l.frame(t) }; return o }

    @Test fun aPressSquashesAndLetsGo() {
        val l = Life(); l.frame(0.0)
        l.touchDown(0f, 0f, 0.0)
        val pressed = settle(l, 0.0, 0.5).pose
        assertTrue(pressed.squashY < 0.95f && pressed.squashX > 1.03f)
        l.touchUp()
        val free = settle(l, 0.5, 1.5).pose
        assertEquals(1f, free.squashY, 0.01f)
    }

    @Test fun eyesFollowTheFingerThenTheMood() {
        val l = Life(); l.frame(0.0)
        l.touchDown(0.9f, 0f, 0.0)
        assertTrue(settle(l, 0.0, 0.6).pose.gazeX > 0.7f)
        l.touchUp()
        assertEquals(0f, settle(l, 0.6, 1.0).pose.gazeX, 0.02f)
    }

    @Test fun aRubIsAPet() {
        val l = Life()
        l.touchDown(0f, 0f, 0.0)
        var petted = false
        var t = 0.0
        for (x in listOf(0.2f, -0.2f, 0.2f, -0.2f, 0.2f)) { t += 0.1; petted = l.touchMove(x, 0f, t) || petted }
        assertTrue(petted)
        assertTrue(l.frame(t + 0.3).pose.hearts in 0f..1f)
    }

    @Test fun aSlowDragIsNotAPet() {
        val l = Life()
        l.touchDown(0f, 0f, 0.0)
        var petted = false
        var t = 0.0
        for (i in 1..10) { t += 0.1; petted = l.touchMove(i * 0.1f, 0f, t) || petted }
        assertFalse(petted)
    }

    @Test fun aTapHopsAndBlinks() {
        val l = Life(); l.frame(0.0)
        l.tap(0.0)
        val o = l.frame(0.05)
        assertTrue(o.pose.blink)
        assertTrue(l.frame(0.3).pose.lift > 0.02f)
    }

    @Test fun reducedMotionSnapsAndDropsEffects() {
        val l = Life(reducedMotion = true)
        l.mood(dev.blaise.mochi.Mood.THINKING, 0.0)
        l.tilt(1f, 1f); l.tap(0.0)
        val o = l.frame(0.3)
        assertEquals(0, o.pose.motes); assertEquals(0f, o.lightX); assertEquals(0f, o.pose.lift)
        l.mood(dev.blaise.mochi.Mood.DONE, 1.0)
        val d = l.frame(1.3).pose
        assertEquals(0f, d.lift); assertEquals(0f, d.tilt); assertEquals(-1f, d.burst)
    }

    @Test fun talkingOpensTheMouth() {
        val l = Life(); l.frame(0.0)
        l.talking(1f)
        assertTrue(settle(l, 0.0, 0.3).pose.talk > 0.8f)
    }
}
