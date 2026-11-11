package dev.blaise.ghost.ghost

import dev.blaise.ghost.Mood
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin

/**
 * The Ghost-Prime mark (from the Logo board, 32×32): a ghost silhouette with a wavy hem, angled
 * eyes and a top specular. Pure: the path data plus mood → pose. The app's GhostPainter parses the
 * paths and draws them with the crimson liquid-glass treatment.
 */
object GhostMark {
    const val VIEW = 32f
    const val BODY = "M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z"
    const val EYES = "M10 18H13L15 11H12ZM17 18H20L22 11H19Z"
    const val SPECULAR = "M9.2 9.6C10.5 6.7 13 5 16 5"
}

/** One frame of the Ghost's body language. bob in body-heights, sway in radians, eyeOpen 0..1.2, glow/ring 0..1. */
data class GhostPose(
    val bob: Float = 0f,
    val sway: Float = 0f,
    val eyeOpen: Float = 1f,
    val glow: Float = 0.5f,
    val ring: Float = 0f,
    val blink: Boolean = false,
)

/** mood + seconds → pose. Mirrors MoodAnimator so the Ghost buddy reacts the same way Ghost does. */
class GhostAnim(private val blinkEveryS: Double = 3.4) {
    var mood: Mood = Mood.IDLE
        private set
    private var setAt = Double.NEGATIVE_INFINITY
    fun set(mood: Mood, atS: Double) { this.mood = mood; setAt = atS }
    fun isActive(atS: Double): Boolean = atS - setAt < 1.0 || mood in WORKING

    fun pose(atS: Double): GhostPose {
        // A slow float: ghosts drift up and down and sway a little.
        val bob = (sin(2 * PI * atS / FLOAT_S) * 0.05).toFloat()
        val sway = (sin(2 * PI * atS / (FLOAT_S * 1.7) + 0.6) * 0.05).toFloat()
        val blink = atS >= blinkEveryS && (atS % blinkEveryS) < BLINK_S
        val base = GhostPose(bob = bob, sway = sway, blink = blink)
        val t = atS - setAt
        return when (mood) {
            Mood.IDLE -> base
            Mood.LISTENING -> base.copy(glow = 0.9f, bob = bob + 0.04f)
            Mood.THINKING -> base.copy(glow = 0.95f, ring = 0.4f)
            Mood.DRIVING -> base.copy(glow = 1f, ring = 1f)
            Mood.DONE -> base.copy(bob = bob + (sin(11 * t) * exp(-2.4 * t) * 0.12).toFloat(), glow = 1f)
            Mood.WORRIED -> base.copy(eyeOpen = 0.8f, sway = (0.08 * sin(19 * t) * exp(-2.0 * t)).toFloat(), glow = 0.3f)
            Mood.SLEEPY -> base.copy(eyeOpen = 0.12f, glow = 0.25f)
        }
    }

    private companion object {
        const val FLOAT_S = 3.6
        const val BLINK_S = 0.12
        val WORKING = setOf(Mood.THINKING, Mood.DRIVING, Mood.LISTENING)
    }
}
