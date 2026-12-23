package com.ghostprime.connector

import android.content.Context
import android.graphics.Canvas
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RectF
import android.graphics.Shader
import androidx.core.graphics.ColorUtils
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.acos
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

/**
 * The ghost opens into its card, or the card goes back into it. One body of glass is drawn out of the ghost, hangs on to it by a neck that gets
 * thinner and lets go, spreads to where the card is, and parts there into the panel and the composer. Going back is the same the other way round.
 *
 * It happens in the window that the light around the screen is in, because the ghost and the card have windows no bigger than themselves. All
 * places are in screen pixels. [ghost] says where the ghost's circle is now, for it may be on its way; [panel] and [composer] where the two
 * pieces of the card are, with [round] for the panel's corners. [then] is called when the glass has arrived.
 */
internal class Pour(private val ghost: () -> RectF, private val panel: RectF, private val composer: RectF, private val round: Float, val opens: Boolean, val then: () -> Unit = {}) {
    val ms get() = if (opens) OPEN else BACK
    var began = 0L

    private val from = ghost()
    private val whole = RectF(panel).apply { union(composer) }
    private val body = RectF()
    private val shape = Path()
    private val part = Path()

    fun draw(c: Canvas, g: Liquid, now: Long) {
        if (began == 0L) began = now
        val done = ((now - began) / ms.toFloat()).coerceIn(0f, 1f)
        val x = if (opens) done else 1 - ease(done)
        val ball = ghost()
        flow(x, ball, g.reach)
        // The card lies over this window or under it, depending on which came first. So it is there in full before this goes, and this is there
        // in full before the card goes.
        val a = if (opens) 1 - ease((x - .8f) / .18f) else ease(done * ms / TAKES)
        c.save()
        part.rewind(); part.addCircle(ball.centerX(), ball.centerY(), ball.width() / 2, Path.Direction.CW)
        c.clipOutPath(part) // it comes from behind the ghost
        g.draw(c, shape, a)
        c.restore()
    }

    /** The shape at [x], from 0, the ghost's own circle, to 1, the card. */
    private fun flow(x: Float, ball: RectF, reach: Float) {
        // The side that has the longer way leaves first and the other one follows: so it falls like a drop, and spreads where it lands.
        val down = whole.centerY() > from.centerY()
        val lead = out(x / .46f); val late = ease((x - .1f) / .42f); val wide = soft((x - .2f) / .42f)
        body.set(way(from.left, whole.left, wide), way(from.top, whole.top, if (down) late else lead), way(from.right, whole.right, wide), way(from.bottom, whole.bottom, if (down) lead else late))
        if (body.width() < 2 || body.height() < 2) body.set(from)
        val most = min(body.width(), body.height()) / 2
        shape.rewind()
        val slit = ease((x - .56f) / .28f)
        val r = way(most, min(round, most), ease((x - .34f) / .28f))
        if (slit <= 0) shape.addRoundRect(body, r, r, Path.Direction.CW) else part(slit)
        neck(ball, r, most, reach)
    }

    /** It parts from both sides at once, and what still holds in the middle is a film with hollow ends. */
    private fun part(slit: Float) {
        shape.addRoundRect(panel, round, round, Path.Direction.CW)
        part.rewind(); part.addRoundRect(composer, composer.height() / 2, composer.height() / 2, Path.Direction.CW)
        shape.op(part, Path.Op.UNION)
        val half = panel.width() / 2 * (1 - slit) - round * slit
        if (half <= 0) return
        val x = panel.centerX(); val top = panel.bottom - round; val end = composer.top + composer.height() / 2; val mid = (panel.bottom + composer.top) / 2
        val hollow = min(half, round * 1.1f)
        part.rewind()
        part.moveTo(x - half, top); part.quadTo(x - half + hollow, mid, x - half, end)
        part.lineTo(x + half, end); part.quadTo(x + half - hollow, mid, x + half, top)
        part.close()
        shape.op(part, Path.Op.UNION)
    }

    /** Between the ghost and the nearest end of the body, the way two drops hang together that have just touched. */
    private fun neck(ball: RectF, corner: Float, most: Float, reach: Float) {
        val r1 = ball.width() / 2
        val r2 = min(most, r1 * 1.25f)
        val x1 = ball.centerX(); val y1 = ball.centerY()
        // Its second circle lies wholly inside the body, as close to the ghost as the body's [corner]s let it: outside, the neck would end in nothing.
        val k = max(corner, r2)
        val kx = x1.coerceIn(body.left + k, max(body.left + k, body.right - k)); val ky = y1.coerceIn(body.top + k, max(body.top + k, body.bottom - k))
        val go = min(1f, (k - r2) / max(1f, hypot(x1 - kx, y1 - ky)))
        val x2 = kx + (x1 - kx) * go; val y2 = ky + (y1 - ky) * go
        val d = hypot(x2 - x1, y2 - y1)
        val hold = .5f * (1 - (d - r1 - r2) / reach).coerceAtMost(1f)
        if (hold <= .04f || d <= abs(r1 - r2) + 1f) return
        val (u1, u2) = if (d < r1 + r2) acos(((r1 * r1 + d * d - r2 * r2) / (2 * r1 * d)).coerceIn(-1f, 1f)) to acos(((r2 * r2 + d * d - r1 * r1) / (2 * r2 * d)).coerceIn(-1f, 1f)) else 0f to 0f
        val to = atan2(y2 - y1, x2 - x1)
        val open = acos(((r1 - r2) / d).coerceIn(-1f, 1f))
        val a1 = u1 + (open - u1) * hold; val a2 = PI.toFloat() - u2 - (PI.toFloat() - u2 - open) * hold
        val quarter = PI.toFloat() / 2
        fun px(x: Float, r: Float, a: Float) = x + r * cos(a)
        fun py(y: Float, r: Float, a: Float) = y + r * sin(a)
        val ax = px(x1, r1, to + a1); val ay = py(y1, r1, to + a1); val bx = px(x2, r2, to + a2); val by = py(y2, r2, to + a2)
        val cx = px(x2, r2, to - a2); val cy = py(y2, r2, to - a2); val dx = px(x1, r1, to - a1); val dy = py(y1, r1, to - a1)
        val pull = min(hold * 2.4f, hypot(bx - ax, by - ay) / (r1 + r2)) * min(1f, d * 2 / (r1 + r2))
        val ax2 = px(ax, r1 * pull, to + a1 - quarter); val ay2 = py(ay, r1 * pull, to + a1 - quarter); val bx2 = px(bx, r2 * pull, to + a2 + quarter); val by2 = py(by, r2 * pull, to + a2 + quarter)
        val cx2 = px(cx, r2 * pull, to - a2 - quarter); val cy2 = py(cy, r2 * pull, to - a2 - quarter); val dx2 = px(dx, r1 * pull, to - a1 + quarter); val dy2 = py(dy, r1 * pull, to - a1 + quarter)
        // How wide it is half way. Glass as thin as a hair doesn't hold.
        val waist = (cos(to) * ((ay + by - cy - dy) + 3 * (ay2 + by2 - cy2 - dy2)) - sin(to) * ((ax + bx - cx - dx) + 3 * (ax2 + bx2 - cx2 - dx2))) / 8
        if (waist < reach / 25) return
        part.rewind()
        part.moveTo(ax, ay)
        part.cubicTo(ax2, ay2, bx2, by2, bx, by)
        part.lineTo(cx, cy)
        part.cubicTo(cx2, cy2, dx2, dy2, dx, dy)
        part.close()
        shape.op(part, Path.Op.UNION)
    }

    companion object {
        const val OPEN = 440L
        const val BACK = 320L
        /** Opening: when the card starts to show, and how long it takes. */
        const val LANDS = 250L
        const val COMES = 100L
        /** Going back: how long this takes to cover the card, and then the card to go. */
        const val TAKES = 45L
        const val GOES = 60L

        private fun way(a: Float, b: Float, k: Float) = a + (b - a) * k
        private fun ease(v: Float) = v.coerceIn(0f, 1f).let { it * it * (3 - 2 * it) }
        private fun out(v: Float) = 1 - v.coerceIn(0f, 1f).let { (1 - it) * (1 - it) * (1 - it) }
        /** Goes a little too far and comes back. */
        private fun soft(v: Float) = v.coerceIn(0f, 1f).let { val b = it - 1; 1 + 1.9f * b * b * b + .9f * b * b }
    }
}

/** Painted glass of any shape: what [Cover] is while it flows. */
internal class Liquid(c: Context) {
    private val dp = Gp.dp(c, 1f)
    /** How far a neck can be pulled before it lets go. */
    val reach = 64 * dp
    private val lights = Lights(c)
    private val fill: LinearGradient
    private val rim: LinearGradient
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeJoin = Paint.Join.ROUND }
    private val at = Matrix()
    private val box = RectF()

    init {
        val body = Gp.color(c, R.color.gp_lg_cover) or (255 shl 24)
        fill = LinearGradient(0f, 0f, 0f, 1f, listOf(R.color.gp_lg_deep_top, R.color.gp_lg_deep_mid, R.color.gp_lg_deep_end).map { ColorUtils.compositeColors(Gp.color(c, it), body) }.toIntArray(), floatArrayOf(0f, .38f, 1f), Shader.TileMode.CLAMP)
        val hi = Gp.color(c, R.color.gp_lg_hi); val lo = Gp.color(c, R.color.gp_lg_lo); val mid = Gp.color(c, R.color.gp_lg_mid)
        rim = LinearGradient(0f, 0f, 1f, 1f, intArrayOf(hi, hi, mid, lo, mid, hi), floatArrayOf(0f, .16f, .34f, .56f, .82f, 1f), Shader.TileMode.CLAMP)
    }

    fun draw(c: Canvas, shape: Path, a: Float) {
        shape.computeBounds(box, true)
        if (a <= 0 || box.isEmpty) return
        at.setScale(1f, box.height()); at.postTranslate(0f, box.top); fill.setLocalMatrix(at)
        paint.shader = fill; paint.alpha = (244 * a).toInt()
        c.drawPath(shape, paint)
        c.save()
        c.clipPath(shape)
        lights.draw(c, box, a)
        at.setScale(box.width(), box.height()); at.postTranslate(box.left, box.top); rim.setLocalMatrix(at)
        line.shader = rim
        for (i in 0..2) { line.strokeWidth = (16 - 5 * i) * dp; line.alpha = (28 * a).toInt(); c.drawPath(shape, line) }
        line.strokeWidth = 3 * dp; line.alpha = (255 * a).toInt(); c.drawPath(shape, line) // the outer half of it is cut off
        c.restore()
    }
}
