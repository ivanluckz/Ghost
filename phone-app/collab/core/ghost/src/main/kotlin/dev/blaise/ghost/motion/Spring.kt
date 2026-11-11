package dev.blaise.ghost.motion

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.min

/**
 * A spring in Apple's terms (apple-design §4): [damping] ratio (1 = no overshoot, < 1 bounces) and
 * [response] in seconds. It always moves from the live value with the live velocity, so changing
 * [target] mid-flight never jumps. Steps are split so a dropped frame cannot blow it up.
 */
class Spring(var damping: Float = 1f, var response: Float = 0.35f) {
    var value = 0f
        private set
    var velocity = 0f
        private set
    var target = 0f

    fun snap(v: Float) { value = v; target = v; velocity = 0f }
    fun kick(v: Float) { velocity += v }

    val settled: Boolean get() = abs(value - target) < EPS && abs(velocity) < EPS

    fun step(dt: Float): Float {
        val total = dt.coerceIn(0f, MAX_DT)
        val n = ceil(total / SUB).toInt().coerceAtLeast(1)
        val h = total / n
        val w = (2 * PI / response.coerceAtLeast(0.02f)).toFloat()
        val k = w * w
        val c = 2 * damping * w
        repeat(n) {
            val a = -k * (value - target) - c * velocity
            velocity += a * h
            value += velocity * h
        }
        if (settled) { value = target; velocity = 0f }
        return value
    }

    private companion object {
        const val EPS = 0.0005f
        const val SUB = 1f / 240
        val MAX_DT = min(0.25f, 1f)
    }
}
