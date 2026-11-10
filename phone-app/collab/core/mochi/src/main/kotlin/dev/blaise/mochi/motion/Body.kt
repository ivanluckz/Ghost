package dev.blaise.mochi.motion

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.sin
import kotlin.math.sqrt

/** Squash and stretch that keeps Mochi's volume: sx × sy = 1. */
object Squash {
    private const val MAX = 0.18f

    /** Upward speed (body heights per second, negative = rising) → (sx, sy). */
    fun fromVelocity(vy: Float): Pair<Float, Float> = of((-vy * 0.08f).coerceIn(-MAX, MAX))

    /** A finger pressing down with [amount] 0..1 squashes Mochi wide and low. */
    fun press(amount: Float): Pair<Float, Float> = of(-amount.coerceIn(0f, 1f) * 0.14f)

    /** stretch > 0 is taller and thinner, < 0 wider and lower. */
    fun of(stretch: Float): Pair<Float, Float> { val sy = 1f + stretch; return (1f / sy) to sy }
}

/** Where the pupils go: a direction in eye space, at most 1 long, still inside a small dead zone. */
object Gaze {
    private const val DEAD = 0.06f

    fun look(dx: Float, dy: Float): Pair<Float, Float> {
        val d = hypot(dx, dy)
        if (d < DEAD) return 0f to 0f
        val s = if (d > 1f) 1f / d else 1f
        return dx * s to dy * s
    }
}

/** A mote, heart or sparkle: position in Mochi's 512-unit space, size, opacity 0..1. */
data class Mote(val x: Float, val y: Float, val r: Float, val alpha: Float)

/** Mochi's little effects, all from a fixed pool so a busy moment never costs more than [MAX] draws. */
object Motes {
    const val MAX = 12
    private const val CX = 256f
    private const val CY = 290f

    /** Thinking: [count] motes on a tilted ring around Mochi, each a little out of phase. */
    fun orbit(t: Float, count: Int): List<Mote> = List(count.coerceIn(0, MAX)) { i ->
        val a = t * 1.6f + i * (2f * PI.toFloat() / count.coerceAtLeast(1))
        val depth = sin(a)
        Mote(CX + cos(a) * 210f, CY - 40f + depth * 46f, 9f + 4f * (depth + 1f), 0.45f + 0.4f * (depth + 1f) / 2f)
    }

    /** Done: a ring of sparkles flying out and fading over one [progress] 0..1; empty after. */
    fun burst(progress: Float): List<Mote> {
        if (progress !in 0f..1f) return emptyList()
        val ease = 1f - (1f - progress) * (1f - progress)
        return List(8) { i ->
            val a = i * (PI.toFloat() / 4f) + 0.3f
            Mote(CX + cos(a) * (150f + 140f * ease), CY + sin(a) * (130f + 120f * ease), 10f * (1f - progress * 0.6f), 1f - progress)
        }
    }

    /** Petted: two hearts rising and fading over [progress] 0..1. */
    fun hearts(progress: Float): List<Mote> {
        if (progress !in 0f..1f) return emptyList()
        return List(2) { i ->
            val wob = sin(progress * 9f + i * 2f) * 10f
            Mote(CX + (if (i == 0) -110f else 120f) + wob, 160f - progress * (110f + i * 30f), 22f + i * 4f, 1f - progress * progress)
        }
    }

    /** A soft settle curve for hops: 0 → peak → 0 over [t] seconds with a little bounce. */
    fun hop(t: Float): Float = if (t < 0f || t > 0.9f) 0f else (sin(t / 0.9f * PI.toFloat()) * exp(-1.8f * t) * 0.16f)

    /** Unit-length helper for tests and callers. */
    fun length(x: Float, y: Float) = sqrt(x * x + y * y)
}
