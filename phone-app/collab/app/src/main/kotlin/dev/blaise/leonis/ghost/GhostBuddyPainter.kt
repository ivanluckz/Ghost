package dev.blaise.leonis.ghost

import android.graphics.Bitmap
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import dev.blaise.ghost.Extra
import dev.blaise.ghost.Friend
import dev.blaise.ghost.Geometry
import dev.blaise.ghost.GhostLook
import dev.blaise.ghost.Pose
import dev.blaise.ghost.motion.Mote
import dev.blaise.ghost.motion.Motes
import kotlin.math.cos
import kotlin.math.sin
import kotlin.math.tan

/**
 * One drawing of Ghost: the look (season × time), the pose (mood), whether to paint the sky behind it,
 * a slow clock for the friend, and where the light leans ([lightX], [lightY] −1..1, from tilt or touch).
 */
data class GhostFrame(val look: GhostLook, val pose: Pose, val sky: Boolean, val t: Float = 0f, val lightX: Float = 0f, val lightY: Float = 0f)

/**
 * Draws Ghost (Twinkle) on an android.graphics.Canvas inside a size × size square at the origin.
 * Compose, the overlay View and the widget bitmap all share this one drawing. Everything is in the
 * mockup's 512-unit space and scaled, so the widget and the 48 dp buddy are the same picture.
 *
 * Plan 4, the lit body (after Pixar's soft volumetric characters: a soft, glowing volume with a crisp
 * face): the silhouette with its soft halo, ambient shade and warm inner glow is rendered once per
 * look and size into a bitmap; each frame then adds only the moving key light and rim (shaders moved
 * by a matrix, nothing allocated), the face, and the effects.
 */
object GhostBuddyPainter {
    private const val U = 512f
    private const val COCOA = 0xFF3A2216.toInt()
    private const val CHEEK = 0x80FF7F7F.toInt()
    private const val AMBER = 0xFFFFB547.toInt()
    private const val STAR_FILL = 0xFFFFE08A.toInt()
    private const val STAR_EDGE = 0xFFFFF2CC.toInt()
    private const val SUN_FILL = 0xFFFFD36B.toInt()
    private const val MOON_FILL = 0xFFFFF2CC.toInt()
    private const val TONGUE = 0xFFE87A86.toInt()
    private const val HEART = 0xFFFF8FA3.toInt()
    private const val BASE_Y = 410f

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; textAlign = Paint.Align.CENTER; isFakeBoldText = true }
    private val bmpPaint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val tmp = Path()
    private val rect = RectF()
    private val unit = RectF(0f, 0f, U, U)
    private val m = Matrix()

    // Moving lights: made once, then only their matrix changes.
    private val keyLight = RadialGradient(0f, 0f, 1f, intArrayOf(0x66FFF1D6, 0x24FFF1D6, 0x00FFF1D6), floatArrayOf(0f, 0.45f, 1f), Shader.TileMode.CLAMP)
    private val shadowShader = RadialGradient(0f, 0f, 1f, intArrayOf(0x55000000, 0x00000000), null, Shader.TileMode.CLAMP)
    private val moteShader = RadialGradient(0f, 0f, 1f, intArrayOf(0xFFFFF4D6.toInt(), 0xCCFFD27A.toInt(), 0x00FFB547), floatArrayOf(0f, 0.35f, 1f), Shader.TileMode.CLAMP)
    // The friend's glow, one unit gradient per colour; its strength goes through the paint's alpha.
    private val sunGlow = RadialGradient(0f, 0f, 1f, (SUN_FILL and 0x00FFFFFF) or 0xFF000000.toInt(), SUN_FILL and 0x00FFFFFF, Shader.TileMode.CLAMP)
    private val starGlow = RadialGradient(0f, 0f, 1f, (STAR_FILL and 0x00FFFFFF) or 0xFF000000.toInt(), STAR_FILL and 0x00FFFFFF, Shader.TileMode.CLAMP)
    // Friend shapes at the origin, built once and moved with the canvas.
    private val starShape = Path().apply {
        Geometry.starPath(0f, 0f, Geometry.STAR_OUTER, Geometry.STAR_INNER).forEachIndexed { i, p -> if (i == 0) moveTo(p.x, p.y) else lineTo(p.x, p.y) }
        close()
    }
    private val moonShape = Path().apply {
        addCircle(0f, 0f, Geometry.MOON_R, Path.Direction.CW)
        op(Path().apply { addCircle(14f, -8f, Geometry.MOON_R * 0.85f, Path.Direction.CW) }, Path.Op.DIFFERENCE)
    }
    private var keyLx = Float.NaN
    private var keyLy = Float.NaN

    // Fixed scatter for petals, snow and night stars (pseudo-random, so the picture is stable).
    private val scatter = floatArrayOf(96f, 120f, 430f, 96f, 70f, 230f, 450f, 250f, 130f, 70f, 300f, 60f, 60f, 400f, 460f, 380f, 210f, 90f, 390f, 300f, 40f, 310f, 480f, 180f)

    /** The silhouette and its static shading for one look at one pixel size. */
    private class Body(val look: GhostLook, val px: Int, val path: Path, val bitmap: Bitmap, val skyFill: Shader, val skyGlow: Shader)
    private val cache = ArrayDeque<Body>()

    private fun body(look: GhostLook, px: Int): Body = synchronized(cache) {
        cache.firstOrNull { it.look == look && it.px == px }?.let { return it }
        val path = Path()
        for (p in Geometry.scaled(Geometry.puffs, look)) { tmp.rewind(); tmp.addCircle(p.cx, p.cy, p.r, Path.Direction.CW); path.op(tmp, Path.Op.UNION) }
        val b = Geometry.base
        tmp.rewind(); tmp.addRoundRect(b.x, b.y + look.baseFlatness * 20f, b.x + b.w, b.y + b.h + look.baseFlatness * 20f, b.rx, b.rx, Path.Direction.CW)
        path.op(tmp, Path.Op.UNION)
        val bmp = Bitmap.createBitmap(px.coerceAtLeast(8), px.coerceAtLeast(8), Bitmap.Config.ARGB_8888)
        val c = Canvas(bmp)
        c.scale(px / U, px / U)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        // A soft halo just outside the edge: the fluff.
        p.shader = LinearGradient(0f, 130f, 0f, 410f, (argb(look.bodyTop) and 0x00FFFFFF) or 0x4D000000, (argb(look.bodyBottom) and 0x00FFFFFF) or 0x4D000000, Shader.TileMode.CLAMP)
        p.maskFilter = BlurMaskFilter(10f, BlurMaskFilter.Blur.OUTER)
        c.drawPath(path, p)
        p.maskFilter = null
        // The body's own colour.
        p.shader = LinearGradient(0f, 130f, 0f, 410f, argb(look.bodyTop), argb(look.bodyBottom), Shader.TileMode.CLAMP)
        c.drawPath(path, p)
        c.save(); c.clipPath(path)
        // Terminator: the side away from the friend falls into shade.
        p.shader = RadialGradient(Geometry.star.x, Geometry.star.y, 430f, intArrayOf(0x00000000, 0x00000000, (argb(darken(look.bodyBottom, 0.4f)) and 0x00FFFFFF) or 0x4D000000), floatArrayOf(0f, 0.68f, 1f), Shader.TileMode.CLAMP)
        c.drawRect(unit, p)
        // Light passing through: a warm glow low in the body.
        p.shader = RadialGradient(256f, 330f, 200f, intArrayOf(0x73FFC58A, 0x00FFC58A), null, Shader.TileMode.CLAMP)
        c.drawRect(unit, p)
        // Ambient occlusion where the puffs meet the base, and under the base.
        p.shader = LinearGradient(0f, 340f, 0f, 430f, 0x00000000, 0x40000000, Shader.TileMode.CLAMP)
        c.drawRect(unit, p)
        for (cr in CREASES) { p.shader = RadialGradient(cr[0], cr[1], cr[2], 0x1A000000, 0x00000000, Shader.TileMode.CLAMP); c.drawCircle(cr[0], cr[1], cr[2], p) }
        // The rim: sky light catching the edge on the far side from the friend (baked: stroking the
        // outline every frame was the costliest step on a small GPU).
        val sp = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = 18f; strokeJoin = Paint.Join.ROUND }
        sp.shader = LinearGradient(150f, 410f, 300f, 260f, (argb(lighten(look.skyBottom, 0.55f)) and 0x00FFFFFF) or 0x73000000, 0x00FFFFFF, Shader.TileMode.CLAMP)
        c.drawPath(path, sp)
        c.restore()
        val skyFill = LinearGradient(0f, 0f, 0f, U, argb(look.skyTop), argb(look.skyBottom), Shader.TileMode.CLAMP)
        val skyGlow = RadialGradient(256f, 500f, 260f, (argb(look.glow) and 0x00FFFFFF) or 0x99000000.toInt(), argb(look.glow) and 0x00FFFFFF, Shader.TileMode.CLAMP)
        Body(look, px, path, bmp, skyFill, skyGlow).also { cache.addFirst(it); while (cache.size > 6) cache.removeLast() }   // never recycle: a recorded frame may still draw it
    }

    /** Shared paints and paths: callers are on the main thread today; the lock keeps a future background render safe. */
    fun draw(canvas: Canvas, frame: GhostFrame, size: Float) = synchronized(this) { drawLocked(canvas, frame, size) }

    private fun drawLocked(canvas: Canvas, frame: GhostFrame, size: Float) {
        val s = size / U
        val look = frame.look
        val pose = frame.pose
        val bd = body(look, size.toInt())
        canvas.save()
        canvas.scale(s, s)

        if (frame.sky) drawSky(canvas, look, frame.lightX, frame.lightY, bd)

        // The friend sits behind the body, orbiting a little.
        val orbit = frame.t * 0.4f
        val fx = Geometry.star.x + cos(orbit) * 10f + frame.lightX * 8f
        val fy = Geometry.star.y + sin(orbit * 2f) * 6f - pose.lift * 60f + frame.lightY * 6f
        drawFriend(canvas, look.friend, fx, fy, pose.glow)

        // Contact shadow on the ground: smaller and fainter as Ghost lifts.
        val lift = pose.lift
        val sh = (1f - lift * 2.2f).coerceIn(0.35f, 1f)
        // Unit shaders are placed with the canvas, never with setLocalMatrix (that rebuilds the native shader).
        fill.shader = shadowShader; fill.alpha = (255 * sh).toInt()
        canvas.save(); canvas.translate(256f, BASE_Y + 22f); canvas.scale(170f * sh, 26f * sh); canvas.drawCircle(0f, 0f, 1f, fill); canvas.restore()
        fill.shader = null; fill.alpha = 255

        if (pose.motes > 0) drawMotes(canvas, pose, front = false)

        // Body transform: lift, tilt, then breath, lean, squash and voice, pivoting on the ground.
        val cx = 256f
        canvas.save()
        canvas.translate(0f, -lift * 200f)
        canvas.rotate(Math.toDegrees(pose.tilt.toDouble()).toFloat(), cx, 300f)
        val lean = 1f + pose.lean * 0.12f + pose.level * 0.05f
        canvas.scale((1f + (pose.breath - 1f) * 0.5f) * lean * pose.squashX, pose.breath * lean * pose.squashY, cx, BASE_Y)

        if (pose.ring > 0f) {
            stroke.shader = null; stroke.color = AMBER
            stroke.alpha = (pose.ring * 200).toInt()
            stroke.strokeWidth = 8f
            val sweep = 300f
            rect.set(cx - 236f, 300f - 236f, cx + 236f, 300f + 236f)
            canvas.drawArc(rect, (frame.t * 140f) % 360f, sweep, false, stroke)
        }

        canvas.drawBitmap(bd.bitmap, null, unit, bmpPaint)

        // Moving light, painted through the body's own outline (no per-frame clip); the shader only
        // moves when the light has (tilt has a dead band, so mostly it doesn't).
        val lx = Geometry.star.x - 40f + frame.lightX * 70f
        val ly = Geometry.star.y + 60f + frame.lightY * 60f
        if (lx != keyLx || ly != keyLy) { keyLx = lx; keyLy = ly; m.setScale(230f, 230f); m.postTranslate(lx, ly); keyLight.setLocalMatrix(m) }
        fill.shader = keyLight; canvas.drawPath(bd.path, fill)
        fill.shader = null

        if (look.extra == Extra.SNOW) {
            fill.color = Color.WHITE
            for (p in Geometry.scaled(Geometry.puffs, look).take(3)) {
                rect.set(p.cx - p.r * 0.7f, p.cy - p.r - 6f, p.cx + p.r * 0.7f, p.cy - p.r * 0.45f)
                canvas.drawOval(rect, fill)
            }
        }

        // The family's top-left shine, sliding a little against the light.
        stroke.color = Color.WHITE
        stroke.alpha = 190
        stroke.strokeWidth = 12f
        val shx = Geometry.shineCentre.x - frame.lightX * 6f
        val shy = Geometry.shineCentre.y - frame.lightY * 5f
        rect.set(shx - Geometry.SHINE_R, shy - Geometry.SHINE_R, shx + Geometry.SHINE_R, shy + Geometry.SHINE_R)
        canvas.drawArc(rect, Geometry.SHINE_START_DEG, Geometry.SHINE_END_DEG - Geometry.SHINE_START_DEG, false, stroke)

        val eyeOpen = if (pose.blink) 0.12f else if (pose.hearts in 0f..1f) 0.14f else pose.eyeOpen
        val gx = pose.gazeX * 9f
        val gy = pose.gazeY * 7f
        for (e in Geometry.eyes) drawEye(canvas, e.x + gx, e.y + gy, eyeOpen, pose.mouth < 0f, happy = pose.hearts in 0f..1f)

        // Cheeks warm up when Ghost is petted.
        fill.color = if (pose.hearts in 0f..1f) 0xB3FF7F86.toInt() else CHEEK
        for (c in Geometry.cheeks) {
            rect.set(c.x - Geometry.CHEEK_RX, c.y - Geometry.CHEEK_RY, c.x + Geometry.CHEEK_RX, c.y + Geometry.CHEEK_RY)
            canvas.drawOval(rect, fill)
        }

        if (pose.talk > 0.04f) drawTalk(canvas, pose.talk) else drawMouth(canvas, pose.mouth)
        canvas.restore()

        if (pose.motes > 0) drawMotes(canvas, pose, front = true)
        if (pose.burst in 0f..1f) for (mo in Motes.burst(pose.burst)) drawSparkle(canvas, mo)
        if (pose.hearts in 0f..1f) for (mo in Motes.hearts(pose.hearts)) drawHeart(canvas, mo)
        if (pose.zzz > 0f) drawZzz(canvas, pose.zzz)
        canvas.restore()
    }

    private fun drawMotes(canvas: Canvas, pose: Pose, front: Boolean) {
        for (mo in Motes.orbit(pose.moteT, pose.motes)) {
            if ((mo.r > 13f) != front) continue
            fill.shader = moteShader; fill.alpha = (mo.alpha * 255).toInt()
            canvas.save(); canvas.translate(mo.x, mo.y); canvas.scale(mo.r * 2.2f, mo.r * 2.2f); canvas.drawCircle(0f, 0f, 1f, fill); canvas.restore()
        }
        fill.shader = null; fill.alpha = 255
    }

    private fun drawSparkle(canvas: Canvas, mo: Mote) {
        stroke.shader = null; stroke.color = STAR_EDGE; stroke.alpha = (mo.alpha * 255).toInt(); stroke.strokeWidth = 4f
        canvas.drawLine(mo.x - mo.r * 1.6f, mo.y, mo.x + mo.r * 1.6f, mo.y, stroke)
        canvas.drawLine(mo.x, mo.y - mo.r * 1.6f, mo.x, mo.y + mo.r * 1.6f, stroke)
        fill.color = STAR_FILL; fill.alpha = (mo.alpha * 255).toInt(); canvas.drawCircle(mo.x, mo.y, mo.r * 0.55f, fill); fill.alpha = 255
    }

    private fun drawHeart(canvas: Canvas, mo: Mote) {
        val r = mo.r
        tmp.rewind()
        tmp.moveTo(mo.x, mo.y + r * 0.9f)
        tmp.cubicTo(mo.x - r * 1.4f, mo.y - r * 0.1f, mo.x - r * 0.6f, mo.y - r * 1.1f, mo.x, mo.y - r * 0.35f)
        tmp.cubicTo(mo.x + r * 0.6f, mo.y - r * 1.1f, mo.x + r * 1.4f, mo.y - r * 0.1f, mo.x, mo.y + r * 0.9f)
        tmp.close()
        fill.color = HEART; fill.alpha = (mo.alpha * 255).toInt(); canvas.drawPath(tmp, fill); fill.alpha = 255
    }

    /** An open, rounded mouth while Ghost speaks; [open] 0..1. */
    private fun drawTalk(canvas: Canvas, open: Float) {
        val mo = Geometry.mouth
        val w = Geometry.MOUTH_W * 0.42f
        val h = 4f + open * 16f
        rect.set(mo.x - w, mo.y - 2f, mo.x + w, mo.y - 2f + h)
        fill.color = COCOA; canvas.drawOval(rect, fill)
        if (h > 10f) { rect.set(mo.x - w * 0.55f, mo.y - 2f + h * 0.5f, mo.x + w * 0.55f, mo.y - 2f + h * 0.95f); fill.color = TONGUE; canvas.drawOval(rect, fill) }
    }

    private fun drawSky(canvas: Canvas, look: GhostLook, lx: Float, ly: Float, bd: Body) {
        fill.shader = bd.skyFill
        canvas.drawRect(0f, 0f, U, U, fill)
        fill.shader = bd.skyGlow
        canvas.drawRect(0f, 0f, U, U, fill)
        fill.shader = null
        // Far layer: the scatter drifts a little against the tilt (parallax with the friend and Ghost).
        canvas.save()
        canvas.translate(-lx * 10f, -ly * 7f)
        when (look.extra) {
            Extra.PETALS -> { fill.color = 0xAAFFB7D5.toInt(); scatterDraw(canvas) { x, y -> rect.set(x - 7f, y - 4f, x + 7f, y + 4f); canvas.save(); canvas.rotate(35f, x, y); canvas.drawOval(rect, fill); canvas.restore() } }
            Extra.SNOW -> { fill.color = 0xCCFFFFFF.toInt(); scatterDraw(canvas) { x, y -> canvas.drawCircle(x, y, 3f, fill) } }
            Extra.NONE -> if (look.friend == Friend.STAR) { fill.color = 0x8CFFFFFF.toInt(); scatterDraw(canvas, 5) { x, y -> canvas.drawCircle(x, y, 2.2f, fill) } }
        }
        canvas.restore()
    }

    private inline fun scatterDraw(canvas: Canvas, count: Int = scatter.size / 2, dot: (Float, Float) -> Unit) {
        for (i in 0 until count) dot(scatter[i * 2], scatter[i * 2 + 1])
    }

    private fun drawEye(canvas: Canvas, x: Float, y: Float, open: Float, worried: Boolean, happy: Boolean = false) {
        val w = Geometry.EYE_W
        val h = Geometry.EYE_H
        if (happy) {
            // Content, eyes closed in an upward curve (^ ^).
            stroke.shader = null; stroke.color = COCOA; stroke.alpha = 255; stroke.strokeWidth = 7f
            tmp.rewind(); tmp.moveTo(x - w / 2 - 2f, y + 4f); tmp.quadTo(x, y - h / 2, x + w / 2 + 2f, y + 4f)
            canvas.drawPath(tmp, stroke)
            return
        }
        canvas.save()
        canvas.skew(tan(Math.toRadians(Geometry.EYE_SKEW_DEG.toDouble())).toFloat(), 0f)
        // skew moves x by y·tan; undo that shift at the eye's own y so the eye stays where the geometry says
        canvas.translate(-y * tan(Math.toRadians(Geometry.EYE_SKEW_DEG.toDouble())).toFloat(), 0f)
        canvas.scale(1f, open.coerceIn(0.08f, 1.25f), x, y + h / 2)
        if (worried) canvas.rotate(if (x < 256f) -12f else 12f, x, y)
        fill.color = COCOA
        tmp.rewind()
        tmp.moveTo(x - w / 2, y - h / 2)
        tmp.lineTo(x + w / 2, y - h / 2)
        tmp.lineTo(x + w / 2, y + h / 2 - w / 2)
        rect.set(x - w / 2, y + h / 2 - w, x + w / 2, y + h / 2)
        tmp.arcTo(rect, 0f, 180f)
        tmp.close()
        canvas.drawPath(tmp, fill)
        if (open > 0.3f) { fill.color = 0xE6FFFFFF.toInt(); canvas.drawCircle(x - 4f, y - 6f, 4.5f, fill) }
        canvas.restore()
    }

    private fun drawMouth(canvas: Canvas, mouth: Float) {
        val m = Geometry.mouth
        val half = Geometry.MOUTH_W / 2 * (if (mouth > 1f) mouth else 1f)
        stroke.shader = null
        stroke.color = COCOA
        stroke.alpha = 255
        stroke.strokeWidth = 6f
        tmp.rewind()
        tmp.moveTo(m.x - half, m.y)
        tmp.quadTo(m.x, m.y + 10f * mouth, m.x + half, m.y)
        canvas.drawPath(tmp, stroke)
    }

    private fun drawFriend(canvas: Canvas, friend: Friend, x: Float, y: Float, glow: Float) {
        fill.shader = if (friend == Friend.SUN) sunGlow else starGlow
        fill.alpha = (0x66 + glow * 0x66).toInt().coerceIn(0, 255)
        canvas.save(); canvas.translate(x, y); canvas.scale(70f, 70f); canvas.drawCircle(0f, 0f, 1f, fill); canvas.restore()
        fill.shader = null; fill.alpha = 255
        when (friend) {
            Friend.STAR -> {
                canvas.save(); canvas.translate(x, y)
                fill.color = STAR_FILL; canvas.drawPath(starShape, fill)
                stroke.shader = null; stroke.color = STAR_EDGE; stroke.alpha = 255; stroke.strokeWidth = 4f; canvas.drawPath(starShape, stroke)
                canvas.restore()
                fill.color = COCOA; canvas.drawCircle(x - 7f, y + 2f, 3.2f, fill); canvas.drawCircle(x + 7f, y + 2f, 3.2f, fill)
            }
            Friend.SUN -> {
                stroke.color = SUN_FILL; stroke.alpha = 200; stroke.strokeWidth = 6f
                for (i in 0 until 8) { val a = i * Math.PI / 4; canvas.drawLine(x + cos(a).toFloat() * 42f, y + sin(a).toFloat() * 42f, x + cos(a).toFloat() * 54f, y + sin(a).toFloat() * 54f, stroke) }
                fill.color = SUN_FILL; canvas.drawCircle(x, y, Geometry.SUN_R, fill)
                fill.color = COCOA; canvas.drawCircle(x - 9f, y - 2f, 3.4f, fill); canvas.drawCircle(x + 9f, y - 2f, 3.4f, fill)
            }
            Friend.MOON -> {
                canvas.save(); canvas.translate(x, y)
                fill.color = MOON_FILL; canvas.drawPath(moonShape, fill)
                canvas.restore()
            }
        }
    }

    private fun drawZzz(canvas: Canvas, zzz: Float) {
        text.alpha = (zzz * 230).toInt()
        text.textSize = 30f; canvas.drawText("z", 372f, 150f, text)
        text.textSize = 22f; canvas.drawText("z", 402f, 118f, text)
        text.textSize = 16f; canvas.drawText("z", 426f, 92f, text)
    }

    private fun argb(rgb: Int): Int = (0xFF shl 24) or (rgb and 0xFFFFFF)
    private fun lighten(rgb: Int, f: Float): Int = mix(rgb, 0xFFFFFF, f)
    private fun darken(rgb: Int, f: Float): Int = mix(rgb, 0x000000, f)
    private fun mix(a: Int, b: Int, f: Float): Int {
        fun ch(sh: Int) = (((a shr sh) and 0xFF) * (1 - f) + ((b shr sh) and 0xFF) * f).toInt().coerceIn(0, 255) shl sh
        return ch(16) or ch(8) or ch(0)
    }

    /** Creases between puffs (x, y, radius) that get a little ambient shade. */
    private val CREASES = arrayOf(floatArrayOf(150f, 360f, 34f), floatArrayOf(362f, 360f, 34f))
}
