package dev.blaise.leonis.ghost

import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.LinearGradient
import android.graphics.Shader
import androidx.core.graphics.PathParser
import dev.blaise.ghost.ghost.GhostMark
import dev.blaise.ghost.ghost.GhostPose
import dev.blaise.ghost.ghost.GpPalette

/**
 * Draws the Ghost-Prime mark as the floating buddy — the ghost silhouette from the design boards,
 * given the liquid-glass / crimson treatment: an accent body with a 145° rim, a top specular, a soft
 * glow, dark eyes that blink, and a conic energy ring while it works. Paths are parsed once; a frame
 * only moves the canvas (float bob + sway) and recolours, so nothing is allocated per frame.
 */
object GhostPainter {
    private val body: Path = PathParser.createPathFromPathData(GhostMark.BODY)
    private val eyes: Path = PathParser.createPathFromPathData(GhostMark.EYES)
    private val specular: Path = PathParser.createPathFromPathData(GhostMark.SPECULAR)

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val rect = RectF()
    private val m = Matrix()

    // Unit shaders moved by the canvas (no per-frame shader rebuild).
    private val glow = RadialGradient(0f, 0f, 1f, intArrayOf(0x66E0102F, 0x00E0102F, 0x00000000), floatArrayOf(0f, 0.6f, 1f), Shader.TileMode.CLAMP)

    fun draw(canvas: Canvas, pose: GhostPose, night: Boolean, size: Float) = synchronized(this) {
        val p = if (night) GpPalette.NIGHT else GpPalette.DAY
        val s = size / GhostMark.VIEW
        canvas.save()
        canvas.scale(s, s)
        val cx = GhostMark.VIEW / 2f

        // Glow behind, brighter while working.
        val gAlpha = (0.25f + pose.glow * 0.5f)
        m.setScale(GhostMark.VIEW * 0.9f, GhostMark.VIEW * 0.9f); m.postTranslate(cx, 17f)
        glow.setLocalMatrix(m); fill.shader = glow; fill.alpha = (gAlpha * 255).toInt()
        canvas.drawCircle(cx, 17f, GhostMark.VIEW * 0.9f, fill)
        fill.shader = null; fill.alpha = 255

        // The energy ring (conic look faked with a thick arc) while it works.
        if (pose.ring > 0f) {
            stroke.shader = null
            stroke.color = (0xFFE0102F).toInt()
            stroke.alpha = (pose.ring * 210).toInt()
            stroke.strokeWidth = 1.4f
            rect.set(2f, 2f, GhostMark.VIEW - 2f, GhostMark.VIEW - 2f)
            canvas.drawArc(rect, -90f, 300f, false, stroke)
        }

        // Float: a gentle bob and sway around the body centre.
        canvas.translate(0f, -pose.bob * GhostMark.VIEW)
        canvas.rotate(Math.toDegrees(pose.sway.toDouble()).toFloat(), cx, 16f)

        // Body: a vivid top-lit crimson, kept saturated (top bright accent → accent → deep accent2).
        fill.shader = LinearGradient(
            0f, 2f, 0f, 31f,
            intArrayOf(lighten(p.accent, 0.22f), argb(p.accent), argb(p.accent2)),
            floatArrayOf(0f, 0.5f, 1f), Shader.TileMode.CLAMP,
        )
        canvas.drawPath(body, fill)
        fill.shader = null

        // A thin 145° liquid-glass rim, only along the lit top-left edge.
        stroke.shader = LinearGradient(2f, 30f, 30f, 2f, 0x00FFFFFF, 0x59FFFFFF, Shader.TileMode.CLAMP)
        stroke.strokeWidth = 1.0f; canvas.drawPath(body, stroke); stroke.shader = null

        // Top specular (the gloss).
        stroke.color = (0xCCFFFFFF).toInt(); stroke.alpha = 190; stroke.strokeWidth = 1.6f
        canvas.drawPath(specular, stroke)

        // Eyes: dark, blinking (eyeOpen scales their height about their centre ~14.5).
        val open = if (pose.blink) 0.1f else pose.eyeOpen.coerceIn(0.1f, 1.2f)
        canvas.save(); canvas.scale(1f, open, cx, 14.5f)
        fill.color = argb(if (night) 0xFF1B0B0F else 0xFF2A1416); canvas.drawPath(eyes, fill)
        canvas.restore()

        canvas.restore()
    }

    private fun argb(c: Long): Int = c.toInt()
    private fun lighten(c: Long, f: Float): Int {
        fun ch(sh: Int) = (((c.toInt() shr sh) and 0xFF) * (1 - f) + 255 * f).toInt().coerceIn(0, 255) shl sh
        return (0xFF shl 24) or ch(16) or ch(8) or ch(0)
    }
}
