package com.ghostprime.connector

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.SweepGradient
import android.graphics.Typeface
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.view.View
import android.view.WindowManager
import android.view.animation.LinearInterpolator
import androidx.core.graphics.PathParser
import kotlin.math.PI
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

// Ghost-Prime's own layer over every app: a liquid frame that wraps the screen while it listens,
// works or talks, a small caption, a ripple where it taps, and whatever the agent draws. It is an
// accessibility overlay, so it needs no permission beyond the Accessibility switch, shows over the
// lock screen too, and never takes a touch (yours or the agent's go straight through).
object Overlay {
    /** Highest first: when several things go on at once, the most urgent one colours the frame. */
    enum class Mood { WAITING, LISTENING, TALKING, WORKING }

    private val ui = Handler(Looper.getMainLooper())
    private val moods = LinkedHashMap<String, Pair<Mood, String>>()
    private var view: OverlayView? = null
    private var owner: GhostAccessibilityService? = null

    /** [who] keeps its own mood until it clears it, so a finished sentence doesn't end the "working" frame. */
    fun show(who: String, mood: Mood, caption: String = "") { ui.post { moods[who] = mood to caption; render() } }
    fun clear(who: String) { ui.post { if (moods.remove(who) != null) render() } }

    /** Mic loudness 0..1: the frame swells with your voice. */
    fun level(v: Float) { ui.post { view?.level = v.coerceIn(0f, 1f) } }

    fun ripple(x: Float, y: Float) { ui.post { if (attach()) view?.ripple(x, y) } }

    /** False when the Accessibility switch is off: there is nothing to draw on then. */
    fun draw(mark: Mark): Boolean {
        if (GhostAccessibilityService.instance == null) return false
        ui.post { if (attach()) view?.add(mark) }
        return true
    }

    fun wipe() { ui.post { view?.wipe(); detachIfIdle() } }

    private fun render() {
        val top = moods.values.minByOrNull { it.first.ordinal }
        if (top != null && !attach()) return
        view?.mood(top?.first, top?.second.orEmpty())
        // The phone must not lock itself in the middle of a task, but may while it waits for you.
        val keep = top != null && top.first != Mood.WAITING
        view?.let { if (it.keepScreenOn != keep) it.keepScreenOn = keep }
        detachIfIdle()
    }

    private fun attach(): Boolean {
        val s = GhostAccessibilityService.instance ?: return false.also { view = null; owner = null }
        if (view != null && owner === s) return true
        val v = OverlayView(s) { detachIfIdle() }
        val lp = WindowManager.LayoutParams(-1, -1, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
            PixelFormat.TRANSLUCENT)
        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        // Decoration must never take a task down with it.
        return runCatching { s.getSystemService(WindowManager::class.java).addView(v, lp) }
            .onSuccess { view = v; owner = s }.isSuccess
    }

    // No window at all while nothing shows: an invisible full-screen layer would still cost battery.
    private fun detachIfIdle() {
        val v = view ?: return
        if (moods.isNotEmpty() || !v.idle()) return
        v.end()
        runCatching { owner?.getSystemService(WindowManager::class.java)?.removeView(v) }
        view = null
        owner = null
    }
}

/** Something the agent draws, in screen pixels. */
class Mark(val path: Path, val label: String, val labelX: Float, val labelY: Float, val color: Int) {
    companion object {
        val COLORS = linkedMapOf("red" to 0xFFFF1A3C.toInt(), "yellow" to 0xFFFFC53D.toInt(), "green" to 0xFF3FE0A4.toInt(),
            "blue" to 0xFF4DA3FF.toInt(), "white" to Color.WHITE)

        fun circle(r: RectF) = Path().apply { RectF(r).also { it.inset(-24f, -24f) }.let { addOval(it, Path.Direction.CW) } }
        fun box(r: RectF) = Path().apply { RectF(r).also { it.inset(-12f, -12f) }.let { addRoundRect(it, 24f, 24f, Path.Direction.CW) } }
        fun underline(r: RectF) = Path().apply {
            moveTo(r.left, r.bottom + 14f)
            cubicTo(r.left + r.width() * .3f, r.bottom + 4f, r.left + r.width() * .6f, r.bottom + 28f, r.right, r.bottom + 12f)
        }

        /** Points at the target from whichever side has room. */
        fun arrow(r: RectF, screenH: Float) = Path().apply {
            val below = r.centerY() < screenH / 2
            val tip = if (below) r.bottom + 16f else r.top - 16f
            val d = if (below) 1f else -1f
            moveTo(r.centerX() + 130f, tip + 300f * d)
            quadTo(r.centerX() - 40f, tip + 220f * d, r.centerX(), tip)
            moveTo(r.centerX() - 50f, tip + 62f * d); lineTo(r.centerX(), tip); lineTo(r.centerX() + 56f, tip + 54f * d)
        }

        /** SVG path data, fitted into a square of [size] px round the centre. Throws on data that isn't a path. */
        fun svg(data: String, cx: Float, cy: Float, size: Float): Path {
            val p = runCatching { PathParser.createPathFromPathData(data) }.getOrNull()
            val b = RectF()
            p?.computeBounds(b, true)
            require(p != null && !p.isEmpty && max(b.width(), b.height()) > 0) { "That isn't valid SVG path data." }
            val k = size / max(b.width(), b.height())
            p.transform(Matrix().apply { postTranslate(-b.centerX(), -b.centerY()); postScale(k, k); postTranslate(cx, cy) })
            return p
        }
    }
}

class OverlayView(ctx: Context, private val onIdle: () -> Unit) : View(ctx) {
    private class Drawn(val mark: Mark, val at: Long) {
        val pieces: List<Path> // one per stroke, so each can be drawn on like handwriting
        val lengths: List<Float>
        init {
            val ps = ArrayList<Path>(); val ls = ArrayList<Float>()
            val pm = PathMeasure(mark.path, false)
            do { if (pm.length > 0) { ps += Path().also { pm.getSegment(0f, pm.length, it, true) }; ls += pm.length } } while (pm.nextContour())
            pieces = ps; lengths = ls
        }
    }

    private companion object {
        const val DRAW_MS = 900L
        const val KEEP_MS = 12_000L
        const val FADE_MS = 500L
        const val RIPPLE_MS = 600L
    }

    private val marks = ArrayList<Drawn>()
    private val ripples = ArrayList<Triple<Float, Float, Long>>()
    private var mood: Overlay.Mood? = null
    private var shown = 0f // the frame's fade, 0..1
    private var caption = ""
    var level = 0f
    private var swell = 0f
    private var t = 0f
    private var clock: ValueAnimator? = null
    private val still = !Motion.on()
    private var hue = intArrayOf()

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) }
    private val edge = Path()
    private val spin = Matrix()
    private val box = RectF()
    private val at = IntArray(2)
    private fun dp(v: Float) = Gp.dp(context, v)

    init {
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS // the agent must not read its own captions
        run()
    }

    private fun run() {
        if (clock != null) return
        // With animations off the frame stands still, but marks still have to expire.
        clock = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 1000; repeatCount = ValueAnimator.INFINITE; interpolator = LinearInterpolator()
            addUpdateListener { tick() }
            if (!still) start()
        }
        if (still) post(object : Runnable { override fun run() { if (clock != null) { tick(); postDelayed(this, 250) } } })
    }

    private var last = SystemClock.uptimeMillis()
    private fun tick() {
        val now = SystemClock.uptimeMillis()
        if (now - last < 30) return // 30 a second is smooth enough, and leaves a slow phone's power to the app being used
        val dt = min(now - last, 100L) / 1000f
        last = now
        if (!still) t += dt
        shown = if (still) (if (mood != null) 1f else 0f) else (shown + (if (mood != null) dt else -dt) * 4f).coerceIn(0f, 1f)
        val want = when (mood) {
            Overlay.Mood.LISTENING -> .25f + .75f * level
            Overlay.Mood.TALKING -> .45f + .4f * sin(t * 9f) * sin(t * 3.7f) // speech-like, the engine gives no level
            Overlay.Mood.WAITING -> .4f + .2f * sin(t * 3f)
            else -> .2f
        }
        swell += (want - swell) * min(1f, dt * 10f)
        marks.removeAll { now - it.at > KEEP_MS + FADE_MS }
        ripples.removeAll { now - it.third > RIPPLE_MS }
        invalidate()
        if (idle()) post(onIdle)
    }

    fun mood(m: Overlay.Mood?, words: String) {
        if (m != null) {
            caption = words
            hue = when (m) {
                Overlay.Mood.WAITING -> intArrayOf(0xFFFFB547.toInt(), 0xFFFF7A2E.toInt(), 0xFFFFD98A.toInt(), 0xFFFFB547.toInt())
                Overlay.Mood.LISTENING -> intArrayOf(0xFFFF1A3C.toInt(), 0xFFFF6FB5.toInt(), 0xFF8B5CFF.toInt(), 0xFFFF4D2E.toInt(), 0xFFFF1A3C.toInt())
                Overlay.Mood.TALKING -> intArrayOf(0xFFFFF0F2.toInt(), 0xFFFF1A3C.toInt(), 0xFFFF8A5C.toInt(), 0xFFFF1A3C.toInt(), 0xFFFFF0F2.toInt())
                Overlay.Mood.WORKING -> intArrayOf(0xFF7A0012.toInt(), 0xFFFF1A3C.toInt(), 0xFF7A0012.toInt(), 0xFFFF4D2E.toInt(), 0xFF7A0012.toInt())
            }
        }
        mood = m
        invalidate()
    }

    fun add(m: Mark) { marks += Drawn(m, SystemClock.uptimeMillis()); invalidate() }
    fun ripple(x: Float, y: Float) { ripples += Triple(x, y, SystemClock.uptimeMillis()); invalidate() }
    fun wipe() { marks.clear(); invalidate() }
    fun idle() = mood == null && shown <= 0f && marks.isEmpty() && ripples.isEmpty()
    fun end() { clock?.cancel(); clock = null }

    override fun onDraw(c: Canvas) {
        val now = SystemClock.uptimeMillis()
        if (shown > 0f && hue.isNotEmpty()) frame(c)
        // Marks are in screen pixels; the window normally starts at 0,0 but some phones shift it.
        getLocationOnScreen(at)
        c.save()
        c.translate(-at[0].toFloat(), -at[1].toFloat())
        for (r in ripples) {
            val k = (now - r.third) / RIPPLE_MS.toFloat()
            line.shader = null; line.strokeWidth = dp(3f); line.color = 0xFFFF1A3C.toInt(); line.alpha = (255 * (1 - k)).toInt().coerceIn(0, 255)
            c.drawCircle(r.first, r.second, dp(8f + 30f * k), line)
        }
        for (d in marks) drawMark(c, d, now)
        c.restore()
        if (shown > 0f && caption.isNotEmpty()) pill(c, caption, width / 2f, dp(58f), (255 * shown).toInt(), Color.WHITE)
    }

    // The liquid frame: the band between the screen's edge and a line that waves along it.
    private fun frame(c: Canvas) {
        val w = width.toFloat(); val h = height.toFloat()
        if (w <= 0 || h <= 0) return
        val shader = SweepGradient(w / 2, h / 2, hue, null)
        spin.setRotate(t * 70f, w / 2, h / 2)
        shader.setLocalMatrix(spin)
        // Three bands, wide and faint to thin and bright: a glow without a blur, which phones draw slowly.
        for ((depth, alpha) in listOf(26f to 50, 15f to 90, 7f to 170)) {
            wave(w, h, dp(depth) * (.55f + .75f * swell), depth)
            edge.fillType = Path.FillType.EVEN_ODD
            edge.addRect(0f, 0f, w, h, Path.Direction.CW)
            fill.shader = shader
            fill.alpha = (alpha * shown).toInt()
            c.drawPath(edge, fill)
        }
        wave(w, h, dp(3.5f) * (.8f + .6f * swell), 3f)
        line.shader = shader; line.strokeWidth = dp(2.5f); line.alpha = (255 * shown).toInt()
        c.drawPath(edge, line)
        line.shader = null
    }

    private fun wave(w: Float, h: Float, depth: Float, seed: Float) {
        edge.rewind()
        val r = dp(34f)
        // Walk the rounded rectangle once; whole numbers of waves make the ends meet.
        box.set(0f, 0f, w, h)
        val per = 2 * (w + h)
        val n = 140
        for (i in 0..n) {
            val f = i / n.toFloat()
            val a = f * 2 * PI.toFloat()
            val d = depth * (1f + .45f * sin(a * 7 + t * 2.1f + seed) + .35f * sin(a * 12 - t * 1.7f + seed * 2)) * .7f + dp(1f)
            var s = f * per
            var x: Float; var y: Float
            if (s < w) { x = s; y = 0f } else if (s < w + h) { x = w; y = s - w } else if (s < 2 * w + h) { x = w - (s - w - h); y = h } else { s -= 2 * w + h; x = 0f; y = h - s }
            x = x.coerceIn(d, w - d); y = y.coerceIn(d, h - d)
            // Round the corners off by pulling points in towards the corner's circle.
            val cx = x.coerceIn(d + r, w - d - r); val cy = y.coerceIn(d + r, h - d - r)
            val dx = x - cx; val dy = y - cy
            val len = kotlin.math.hypot(dx, dy)
            if (dx != 0f && dy != 0f && len > 0) { x = cx + dx / len * r; y = cy + dy / len * r }
            if (i == 0) edge.moveTo(x, y) else edge.lineTo(x, y)
        }
        edge.close()
    }

    private fun drawMark(c: Canvas, d: Drawn, now: Long) {
        val age = now - d.at
        val out = 1f - ((age - KEEP_MS) / FADE_MS.toFloat()).coerceIn(0f, 1f)
        var left = d.lengths.sum() * (if (still) 1f else (age / DRAW_MS.toFloat()).coerceIn(0f, 1f))
        for ((p, len) in d.pieces.zip(d.lengths)) {
            if (left <= 0) break
            val part = if (left >= len) p else Path().also { PathMeasure(p, false).getSegment(0f, left, it, true) }
            left -= len
            // A dark line under the bright one keeps it readable on any app.
            line.color = 0xFF050505.toInt(); line.alpha = (120 * out).toInt(); line.strokeWidth = dp(8f); c.drawPath(part, line)
            line.color = d.mark.color; line.alpha = (255 * out).toInt(); line.strokeWidth = dp(4.5f); c.drawPath(part, line)
        }
        if (d.mark.label.isNotEmpty()) pill(c, d.mark.label, d.mark.labelX, d.mark.labelY, (255 * out).toInt(), d.mark.color)
    }

    private fun pill(c: Canvas, words: String, x: Float, y: Float, alpha: Int, color: Int) {
        text.textSize = dp(14f)
        val maxW = width - dp(56f)
        var s = words.replace('\n', ' ')
        if (text.measureText(s) > maxW) s = s.take(text.breakText(s, true, maxW - text.measureText("…"), null)) + "…"
        val half = text.measureText(s) / 2 + dp(14f)
        val cx = x.coerceIn(half + dp(8f), max(half + dp(8f), width - half - dp(8f)))
        val cy = y.coerceIn(dp(30f), max(dp(30f), height - dp(30f)))
        box.set(cx - half, cy - dp(17f), cx + half, cy + dp(17f))
        fill.shader = null; fill.color = 0xFF0D0608.toInt(); fill.alpha = alpha * 225 / 255
        c.drawRoundRect(box, dp(17f), dp(17f), fill)
        text.color = color; text.alpha = alpha
        c.drawText(s, cx - half + dp(14f), cy + dp(5f), text)
    }
}
