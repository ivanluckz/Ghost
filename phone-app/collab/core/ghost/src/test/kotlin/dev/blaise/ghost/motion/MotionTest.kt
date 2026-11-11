package dev.blaise.ghost.motion

import kotlin.math.abs
import kotlin.math.hypot
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class MotionTest {
    private fun run(s: Spring, seconds: Float, record: (Float) -> Unit = {}) { var t = 0f; while (t < seconds) { s.step(1f / 60); record(s.value); t += 1f / 60 } }

    @Test fun criticallyDampedSettlesWithoutOvershoot() {
        val s = Spring(damping = 1f, response = 0.3f).apply { snap(0f); target = 1f }
        var max = 0f
        run(s, 2f) { max = maxOf(max, it) }
        assertTrue(max <= 1.0005f, "overshot to $max")
        assertTrue(s.settled)
    }

    @Test fun underDampedOvershoots() {
        val s = Spring(damping = 0.6f, response = 0.3f).apply { snap(0f); target = 1f }
        var max = 0f
        run(s, 2f) { max = maxOf(max, it) }
        assertTrue(max > 1.05f, "max $max")
    }

    @Test fun reTargetingKeepsTheLiveValueAndVelocity() {
        val s = Spring(damping = 1f, response = 0.4f).apply { snap(0f); target = 1f }
        run(s, 0.1f)
        val v = s.value; val vel = s.velocity
        s.target = -1f
        assertEquals(v, s.value); assertEquals(vel, s.velocity)
        s.step(1f / 60)
        assertTrue(abs(s.value - v) < 0.05f, "no jump")
    }

    @Test fun largeFrameGapsStayStable() {
        val s = Spring(damping = 0.7f, response = 0.2f).apply { snap(0f); target = 1f }
        s.step(0.5f)   // a dropped half second (screen woke up)
        assertTrue(s.value.isFinite() && abs(s.value) < 3f)
    }

    @Test fun squashKeepsArea() {
        for (v in listOf(-3f, -1f, 0f, 1f, 3f)) {
            val (sx, sy) = Squash.fromVelocity(v)
            assertEquals(1f, sx * sy, 0.001f)
        }
        assertTrue(Squash.fromVelocity(-2f).second > 1f, "rising stretches up")
        assertTrue(Squash.press(1f).second < 1f, "a press squashes")
    }

    @Test fun gazeIsClampedAndHasADeadZone() {
        val (x, y) = Gaze.look(10f, 10f)
        assertTrue(hypot(x, y) <= 1.0001f)
        assertEquals(0f to 0f, Gaze.look(0.02f, -0.02f))
    }

    @Test fun motesNeverExceedTheCap() {
        assertEquals(Motes.MAX, Motes.orbit(1.3f, 40).size)
        assertTrue(Motes.burst(0.5f).size <= Motes.MAX)
        assertTrue(Motes.burst(1.1f).isEmpty())
        assertTrue(Motes.hearts(0.4f).size <= 2)
    }

    @Test fun talkModeEndsOnByeSilenceTapAndScreenOff() {
        val t = TalkMode()
        assertEquals(TalkMode.Action.LISTEN, t.on(TalkMode.Event.Start))
        assertEquals(TalkMode.Action.SEND, t.on(TalkMode.Event.Heard("what's the weather")))
        assertEquals(TalkMode.Action.SPEAK, t.on(TalkMode.Event.Answer("Sunny.")))
        assertEquals(TalkMode.Action.LISTEN, t.on(TalkMode.Event.Spoke))
        assertEquals(TalkMode.Action.END, t.on(TalkMode.Event.Heard("okay bye Ghost")))
        assertEquals(TalkMode.State.OFF, t.state)
        for (end in listOf(TalkMode.Event.Silence, TalkMode.Event.Tap, TalkMode.Event.Stop, TalkMode.Event.ScreenOff)) {
            val m = TalkMode(); m.on(TalkMode.Event.Start)
            assertEquals(TalkMode.Action.END, m.on(end), end.toString())
        }
    }

    @Test fun talkModeIgnoresEventsWhileOffAndCapsTurns() {
        val t = TalkMode(maxTurns = 2)
        assertEquals(TalkMode.Action.NONE, t.on(TalkMode.Event.Heard("hello")))
        t.on(TalkMode.Event.Start)
        repeat(2) { t.on(TalkMode.Event.Heard("hi")); t.on(TalkMode.Event.Answer("hey")) ; if (it == 0) t.on(TalkMode.Event.Spoke) }
        assertEquals(TalkMode.Action.END, t.on(TalkMode.Event.Spoke))
    }
}
