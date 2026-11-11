package dev.blaise.ghost

import dev.blaise.ghost.motion.Motes
import dev.blaise.ghost.motion.Squash
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin

enum class Mood { IDLE, LISTENING, THINKING, DONE, WORRIED, SLEEPY, DRIVING }

/**
 * One frame of Ghost's body language. breath is a scale around 1; lift in body heights; eyeOpen 1 open,
 * 0 shut, 1.2 wide; mouth −1 frown … 1 smile … 1.35 big smile; glow, ring and zzz are 0..1.
 */
data class Pose(
    val breath: Float = 1f,
    val lift: Float = 0f,
    val lean: Float = 0f,
    val tilt: Float = 0f,
    val eyeOpen: Float = 1f,
    val mouth: Float = 1f,
    val glow: Float = 0.5f,
    val ring: Float = 0f,
    val blink: Boolean = false,
    val zzz: Float = 0f,
    /** Squash and stretch, sx × sy = 1 (Plan 4). */
    val squashX: Float = 1f,
    val squashY: Float = 1f,
    /** Where the pupils look, a direction at most 1 long (+x right, +y down). */
    val gazeX: Float = 0f,
    val gazeY: Float = 0f,
    /** Mouth open while speaking, 0..1. */
    val talk: Float = 0f,
    /** Thinking motes on their orbit, and the clock that turns them. */
    val motes: Int = 0,
    val moteT: Float = 0f,
    /** Done's sparkle burst and petting's hearts, progress 0..1 (or −1 when not showing). */
    val burst: Float = -1f,
    val hearts: Float = -1f,
    /** The person's voice level while listening, 0..1. */
    val level: Float = 0f,
)

/** Pure: mood + seconds → pose. The buddy draws at idleFps unless isActive (one second after a change). */
class MoodAnimator(private val blinkEveryS: Double = 3.6) {
    var mood: Mood = Mood.IDLE
        private set
    private var setAt = Double.NEGATIVE_INFINITY

    val idleFps: Int get() = 3
    val activeFps: Int get() = 60

    fun set(mood: Mood, atS: Double) { this.mood = mood; setAt = atS }

    /** Full frame rate for a second after a change, and all the while Ghost is visibly at work. */
    fun isActive(atS: Double): Boolean = atS - setAt < ACTIVE_S || mood in WORKING || (mood == Mood.DONE && atS - setAt < BURST_S)

    fun pose(atS: Double): Pose {
        val breath = (1 + BREATH_AMP * sin(2 * PI * atS / BREATH_PERIOD_S)).toFloat()
        val blink = atS >= blinkEveryS && (atS % blinkEveryS) < BLINK_S
        val base = Pose(breath = breath, blink = blink)
        return when (mood) {
            Mood.IDLE -> base
            Mood.LISTENING -> base.copy(lift = 0.14f, lean = 0.16f, eyeOpen = 1.2f)
            // Thinking looks up toward the friend while three motes circle.
            Mood.THINKING -> base.copy(glow = 0.95f, gazeX = 0.45f, gazeY = -0.7f, motes = 3, moteT = (atS - setAt).toFloat())
            Mood.DONE -> {
                val t = atS - setAt
                val hop = Motes.hop(t.toFloat())
                val (sx, sy) = Squash.of(hop * 0.9f - if (t > 0.75 && t < 0.9) 0.05f else 0f)
                base.copy(tilt = (0.2 * sin(11 * t) * exp(-2.4 * t)).toFloat(), mouth = 1.35f, lift = hop, squashX = sx, squashY = sy,
                    burst = if (t < BURST_S) (t / BURST_S).toFloat() else -1f)
            }
            Mood.WORRIED -> { val t = atS - setAt; base.copy(eyeOpen = 0.85f, mouth = -0.8f, glow = 0.28f, tilt = (0.06 * sin(19 * t) * exp(-2.0 * t)).toFloat()) }
            // Sleepy breathes slower and deeper.
            Mood.SLEEPY -> base.copy(eyeOpen = 0.15f, zzz = 1f, breath = (1 + BREATH_AMP * 1.4 * sin(2 * PI * atS / (BREATH_PERIOD_S * 1.6))).toFloat())
            // Driving the screen: eyes down on the work, the ring tracing.
            Mood.DRIVING -> base.copy(ring = 1f, gazeY = 0.6f, eyeOpen = 0.92f)
        }
    }

    private companion object {
        const val BREATH_AMP = 0.03
        const val BREATH_PERIOD_S = 4.8
        const val BLINK_S = 0.13
        const val ACTIVE_S = 1.0
        const val BURST_S = 0.9
        val WORKING = setOf(Mood.THINKING, Mood.DRIVING, Mood.LISTENING)
    }
}
