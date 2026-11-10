package dev.blaise.mochi.motion

import dev.blaise.mochi.Mood
import dev.blaise.mochi.MoodAnimator
import dev.blaise.mochi.Pose
import kotlin.math.abs
import kotlin.math.sign

/**
 * Mochi being touched, looked at, tilted and heard, on top of its mood (Plan 4 §2). One instance per
 * drawing surface; the buddy, the sheet and the Mochi tab all use it. Positions are relative to
 * Mochi's centre in units of its half-size (−1..1 at the edges). With [reducedMotion] the springs snap
 * and the effects stay off; moods still change.
 */
class Life(var reducedMotion: Boolean = false) {
    val animator = MoodAnimator()
    private val press = Spring(damping = 0.6f, response = 0.28f)
    private val gazeX = Spring(1f, 0.22f)
    private val gazeY = Spring(1f, 0.22f)
    private val lightX = Spring(1f, 0.7f)
    private val lightY = Spring(1f, 0.7f)
    private val talk = Spring(1f, 0.07f)
    private val level = Spring(1f, 0.12f)

    private val springs = arrayOf(press, gazeX, gazeY, lightX, lightY, talk, level)
    private var lookAt: Pair<Float, Float>? = null
    private var hopAt = Double.NEGATIVE_INFINITY
    private var heartsAt = Double.NEGATIVE_INFINITY
    private var blinkAt = Double.NEGATIVE_INFINITY
    private var lastT = Double.NaN

    // Petting: direction changes of a small back-and-forth rub.
    private var rubX = Float.NaN
    private var rubDir = 0f
    private var rubTurns = 0
    private var rubStart = 0.0

    fun mood(m: Mood, atS: Double) = animator.set(m, atS)

    fun touchDown(x: Float, y: Float, atS: Double) {
        press.target = 1f
        lookAt = x to y
        rubX = x; rubDir = 0f; rubTurns = 0; rubStart = atS
    }

    /** Returns true when this move completed a pet (three turns of a rub within 1.8 s). */
    fun touchMove(x: Float, y: Float, atS: Double): Boolean {
        lookAt = x to y
        if (rubX.isNaN()) { rubX = x; return false }
        val dx = x - rubX
        if (abs(dx) < RUB_STEP) return false
        val dir = sign(dx)
        if (rubDir != 0f && dir != rubDir) rubTurns++
        rubDir = dir; rubX = x
        if (atS - rubStart > RUB_WINDOW_S) { rubStart = atS; rubTurns = 0 }
        if (rubTurns >= 3 && atS - heartsAt > HEARTS_S) { pet(atS); rubTurns = 0; return true }
        return false
    }

    fun touchUp() { press.target = 0f; lookAt = null; rubX = Float.NaN }

    fun tap(atS: Double) { if (!reducedMotion) hopAt = atS; blinkAt = atS }
    fun pet(atS: Double) { if (!reducedMotion) heartsAt = atS }

    /** Look toward a point (the composer, a step row), or null to let the mood decide. */
    fun look(x: Float?, y: Float?) { lookAt = if (x == null || y == null) null else x to y }

    /** The phone's tilt, −1..1 on each axis. */
    fun tilt(x: Float, y: Float) { lightX.target = if (reducedMotion) 0f else x.coerceIn(-1f, 1f); lightY.target = if (reducedMotion) 0f else y.coerceIn(-1f, 1f) }

    /** Mouth open while speaking, 0..1. */
    fun talking(open: Float) { talk.target = open.coerceIn(0f, 1f) }

    /** The person's voice level while listening, 0..1. */
    fun hearing(l: Float) { level.target = l.coerceIn(0f, 1f) }

    data class Out(val pose: Pose, val lightX: Float, val lightY: Float)

    fun frame(atS: Double): Out {
        val dt = if (lastT.isNaN()) 0f else (atS - lastT).toFloat().coerceIn(0f, 0.25f)
        lastT = atS
        val raw = animator.pose(atS)
        // Reduced motion: no hop, wobble or squash from the moods; faces and colours still change.
        val base = if (reducedMotion) raw.copy(lift = if (animator.mood == dev.blaise.mochi.Mood.LISTENING) raw.lift else 0f, tilt = 0f, squashX = 1f, squashY = 1f) else raw
        val (gx, gy) = lookAt?.let { Gaze.look(it.first, it.second) } ?: (base.gazeX to base.gazeY)
        gazeX.target = gx; gazeY.target = gy
        if (reducedMotion) for (sp in springs) sp.snap(sp.target) else for (sp in springs) sp.step(dt)

        val (psx, psy) = Squash.press(press.value.coerceIn(0f, 1.3f))
        val hop = Motes.hop((atS - hopAt).toFloat())
        val hearts = ((atS - heartsAt) / HEARTS_S).toFloat()
        val pose = base.copy(
            squashX = base.squashX * psx, squashY = base.squashY * psy,
            gazeX = gazeX.value, gazeY = gazeY.value,
            lift = base.lift + hop,
            blink = base.blink || atS - blinkAt in 0.0..0.12,
            talk = talk.value, level = level.value,
            hearts = if (hearts in 0f..1f) hearts else base.hearts,
            motes = if (reducedMotion) 0 else base.motes,
            burst = if (reducedMotion) -1f else base.burst,
        )
        return Out(pose, lightX.value, lightY.value)
    }

    /** A rub has started (a direction change seen): a host that also drags should hold off. */
    val rubbing: Boolean get() = rubTurns > 0

    /** Whether the surface should draw at full rate right now. The light is left out: it eases fine at the resting rate. */
    fun busy(atS: Double): Boolean = animator.isActive(atS) || press.target != 0f || !press.settled ||
        !talk.settled || talk.target > 0f || !gazeX.settled || !gazeY.settled ||
        atS - hopAt < 1.0 || atS - heartsAt < HEARTS_S

    private companion object {
        const val RUB_STEP = 0.08f
        const val RUB_WINDOW_S = 1.8
        const val HEARTS_S = 1.6
    }
}
