package dev.blaise.mochi

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

data class Pt(val x: Float, val y: Float)

data class Puff(val cx: Float, val cy: Float, val r: Float)

data class RoundRect(val x: Float, val y: Float, val w: Float, val h: Float, val rx: Float)

/** The Twinkle silhouette from docs/brand/mockups/mochi-phone.html, in a 512-unit box. */
object Geometry {
    val puffs = listOf(Puff(256f, 276f, 116f), Puff(186f, 236f, 66f), Puff(318f, 224f, 72f), Puff(162f, 318f, 60f), Puff(350f, 318f, 60f))
    val base = RoundRect(140f, 304f, 232f, 86f, 43f)

    val eyes = listOf(Pt(216f, 282f), Pt(296f, 282f))
    const val EYE_W = 28f
    const val EYE_H = 32f
    /** Ghost's eyes lean; Mochi's are sheared the same way (a rotation looked grumpy in the mockup). */
    const val EYE_SKEW_DEG = -15f

    val cheeks = listOf(Pt(178f, 318f), Pt(334f, 318f))
    const val CHEEK_RX = 21f
    const val CHEEK_RY = 11f

    val mouth = Pt(256f, 316f)
    const val MOUTH_W = 22f

    val shineCentre = Pt(186f, 236f)
    const val SHINE_R = 52f
    const val SHINE_START_DEG = 195f
    const val SHINE_END_DEG = 255f

    /** Where the friend (star, sun or moon) sits. */
    val star = Pt(376f, 156f)
    const val STAR_OUTER = 30f
    const val STAR_INNER = 14f
    const val SUN_R = 34f
    const val MOON_R = 30f

    /** Puffs for a look: winter's are rounder, summer's sit flatter (lower). */
    fun scaled(puffs: List<Puff>, look: MochiLook): List<Puff> =
        puffs.map { Puff(it.cx, it.cy + look.baseFlatness * 20f, it.r * look.roundness) }

    /** A five-point star as ten points, starting at the top and going clockwise. */
    fun starPath(cx: Float, cy: Float, outer: Float, inner: Float): List<Pt> = List(10) { i ->
        val a = -PI / 2 + i * PI / 5
        val r = if (i % 2 == 0) outer else inner
        Pt(tidy(cx + r * cos(a).toFloat()), tidy(cy + r * sin(a).toFloat()))
    }

    private fun tidy(v: Float): Float = if (abs(v) < 1e-4f) 0f else v
}
