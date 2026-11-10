package dev.blaise.mochi

import kotlin.math.sqrt

/** The floating buddy's movement rules, in px. Positions are the buddy's top-left corner. */
object BuddyPhysics {
    const val DEFAULT_FX = 0.92f
    const val DEFAULT_FY = 0.6f
    private const val FLICK_S = 0.25f

    /** The nearer left or right edge, with y kept on screen. */
    fun snap(x: Float, y: Float, w: Float, h: Float, size: Float): Pt {
        val left = x + size / 2 < w / 2
        return Pt(if (left) 0f else w - size, y.coerceIn(0f, (h - size).coerceAtLeast(0f)))
    }

    /** Where a flick ends: a quarter second of the release velocity, then a snap. */
    fun flickTarget(x: Float, y: Float, vx: Float, vy: Float, w: Float, h: Float, size: Float): Pt =
        snap(x + vx * FLICK_S, y + vy * FLICK_S, w, h, size)

    /** Saved fractions back to px (defaults when nothing was saved), clamped to the screen. */
    fun restore(savedX: Float?, savedY: Float?, w: Float, h: Float, size: Float): Pt =
        Pt(((savedX ?: DEFAULT_FX) * w).coerceIn(0f, (w - size).coerceAtLeast(0f)), ((savedY ?: DEFAULT_FY) * h).coerceIn(0f, (h - size).coerceAtLeast(0f)))

    /** A touch that has moved further than the slop is a drag, not a tap. */
    fun isDrag(dx: Float, dy: Float, slopPx: Float): Boolean = sqrt(dx * dx + dy * dy) > slopPx
}
