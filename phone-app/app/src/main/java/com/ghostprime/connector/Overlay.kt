package com.ghostprime.connector

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.Configuration
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PathMeasure
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.RuntimeShader
import android.graphics.SweepGradient
import android.graphics.Typeface
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import android.util.TypedValue
import android.view.RoundedCorner
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import androidx.annotation.RequiresApi
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.PathParser
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

// Ghost-Prime's own layer over every app: a rim of light around the screen while it listens, works or talks, the way light runs through
// the edge of a pane of glass; a small caption, a ripple where it taps, and whatever the agent draws. It is an accessibility overlay, so
// it needs no permission beyond the Accessibility switch, and never takes a touch (yours or the agent's go straight through). It would lie
// over the lock screen as well, so it goes when the phone is locked (Lock.kt), unless Ghost-Prime's own screen is up there.
object Overlay {
    /** Highest first: when several things go on at once, the most urgent one colours the frame. */
    enum class Mood { WAITING, LISTENING, TALKING, WORKING }

    private val ui = Handler(Looper.getMainLooper())
    private val moods = LinkedHashMap<String, Pair<Mood, String>>()
    private var view: OverlayView? = null
    private var owner: GhostAccessibilityService? = null

    /** The most urgent one now, for the floating ghost, which shows it in its own glass. Main thread only. */
    internal val mood get() = moods.values.minOfOrNull { it.first }
    private var loud = 0f

    /** The lock screen's own ghost, while that screen is up ([WakeActivity]): it is told what goes on and how loud you are. Main thread only. */
    internal var stage: ((Mood?, Float) -> Unit)? = null
        set(s) { if (s != field) { field = s; GhostPet.refresh(); render() } }

    /** [who] keeps its own mood until it clears it, so a finished sentence doesn't end the "working" frame. */
    fun show(who: String, mood: Mood, caption: String = "") { ui.post { moods[who] = mood to caption; render() } }
    fun clear(who: String) { ui.post { if (moods.remove(who) != null) render() } }

    /** Mic loudness 0..1: the light swells with your voice. */
    fun level(v: Float) { ui.post { loud = v.coerceIn(0f, 1f); view?.level = loud; GhostPet.hears(loud); stage?.invoke(mood, loud) } }

    /** The ghost's card is up and begins [top] pixels below the top of the screen, or it is gone (null). On its side a phone has so little
     *  height that the card lies over the caption: that goes then, the card says the same. Main thread only. */
    internal fun lid(top: Float?) { card = top ?: Float.MAX_VALUE; view?.lid = card }
    private var card = Float.MAX_VALUE

    fun ripple(x: Float, y: Float) { ui.post { if (attach()) view?.ripple(x, y) } }

    /** False when the Accessibility switch is off: there is nothing to draw on then. */
    fun draw(mark: Mark): Boolean {
        if (GhostAccessibilityService.instance == null) return false
        ui.post { if (attach()) view?.add(mark) }
        return true
    }

    fun wipe() { ui.post { view?.wipe(); detachIfIdle() } }

    /** Glass on its way between the ghost and its card. False when it can't be shown, or nobody would see it: then the card comes and goes without. */
    internal fun pour(p: Pour): Boolean {
        val s = GhostAccessibilityService.instance ?: return false
        if (!Motion.on() || !Screen.on(s) || !attach()) return false
        view?.pour(p)
        return true
    }

    private fun render() {
        GhostPet.feels()
        stage?.invoke(mood, loud)
        val top = moods.values.minByOrNull { it.first.ordinal }
        if (top != null && !attach()) return
        view?.mood(top?.first, if (stage == null) top?.second.orEmpty() else "") // the lock screen says it itself
        // The phone must not lock itself in the middle of a task, but may while it waits for you.
        val keep = top != null && top.first != Mood.WAITING
        view?.let { if (it.keepScreenOn != keep) it.keepScreenOn = keep }
        detachIfIdle()
    }

    private fun hidden(s: GhostAccessibilityService) = stage == null && Lock.hides(s)

    /** The Accessibility switch went off or on. Android takes a window away together with the service it belongs to. Its view may not hear of
     *  that, and would go on drawing for nobody. Or the phone was locked or unlocked. Main thread only. */
    internal fun follow() {
        val s = GhostAccessibilityService.instance
        if (owner === s && (s == null || !hidden(s))) return
        remove()
        if (moods.isNotEmpty()) render()
    }

    private fun attach(): Boolean {
        val s = GhostAccessibilityService.instance
        val hidden = s == null || hidden(s)
        if (s != null && !hidden) Glass.settle(s) // the app's own screen may never have been open since the phone started, and battery saver comes in the middle of a task
        if (view != null && owner === s && !hidden) return true
        remove()
        if (s == null || hidden) return false
        val v = OverlayView(s) { detachIfIdle() }
        v.lid = card
        val lp = WindowManager.LayoutParams(-1, -1, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or
                WindowManager.LayoutParams.FLAG_HARDWARE_ACCELERATED,
            PixelFormat.TRANSLUCENT)
        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        lp.fitInsetsTypes = 0 // the whole screen: by default it would end above the navigation bar
        // Decoration must never take a task down with it.
        return runCatching { s.getSystemService(WindowManager::class.java).addView(v, lp) }
            .onSuccess { view = v; owner = s }.isSuccess
    }

    // No window at all while nothing shows: an invisible full-screen layer would still cost battery.
    private fun detachIfIdle() { if (moods.isEmpty() && view?.idle() == true) remove() }

    private fun remove() {
        val v = view ?: return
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

@SuppressLint("ViewConstructor")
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
        var label: Pill? = null
    }

    private companion object {
        const val DRAW_MS = 900L
        const val KEEP_MS = 12_000L
        const val FADE_MS = 500L
        const val RIPPLE_MS = 700L
    }

    private val marks = ArrayList<Drawn>()
    private val ripples = ArrayList<Triple<Float, Float, Long>>()
    private var pour: Pour? = null
    private var mood: Overlay.Mood? = null
    private var shown = 0f // the frame's fade, 0..1
    private var said = ""
    var level = 0f
    var lid = Float.MAX_VALUE
    private var free = 1f // whether the caption is
    private var swell = .35f
    private var t = 1.2f // with animations off the light stays like this
    private val still get() = !Motion.on()
    private val beat = Beat(ctx) { tick(it) }
    // The mood's colours, on their way from the last ones.
    private val hue = IntArray(4)
    private var from = hue
    private var to = hue
    private var mix = 1f
    private var flow = 0f; private var run = .1f; private var runs = 0f

    private fun dp(v: Float) = Gp.dp(context, v)
    private val rim = RimLight(ctx, dp(1f))
    private val liner = Liner(context)
    private var liquid = Liquid(context)
    private val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private var top = 0f // of the caption
    private var caption = Pill(ctx)
    private val at = IntArray(2)

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS } // the agent must not read its own captions

    // ---------- Time ----------

    override fun onAttachedToWindow() { super.onAttachedToWindow(); room(); wake() }
    override fun onDetachedFromWindow() { end(); super.onDetachedFromWindow() }
    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) { super.onSizeChanged(w, h, ow, oh); room() }
    override fun onConfigurationChanged(c: Configuration) {
        super.onConfigurationChanged(c)
        val old = caption
        caption = Pill(context).also { it.set(said, mood == Overlay.Mood.LISTENING, old.colour, width) } // Night and Day have other colours
        liquid = Liquid(context)
        for (d in marks) d.label = null
        mood?.let { from = hues(context, it); to = from; mix = 1f; from.copyInto(hue) }
        room(); invalidate()
    }

    fun end() { beat.stop(); removeCallbacks(later) }

    /** Something changed. While it moves there are 30 pictures a second, and else none. */
    private fun wake() {
        removeCallbacks(later)
        if (still) tick(0f) else if (isAttachedToWindow) beat.start()
    }
    /** Drawings go when their time is over, also while nothing moves. */
    private val later = Runnable { wake() }

    private fun moves(now: Long) = mood != null || shown > 0 || pour != null || ripples.isNotEmpty() || marks.any { now - it.at < DRAW_MS || now - it.at > KEEP_MS }

    private fun tick(dt: Float) {
        val now = SystemClock.uptimeMillis()
        marks.removeAll { now - it.at > KEEP_MS + FADE_MS }
        ripples.removeAll { now - it.third > RIPPLE_MS }
        val clear = if (top + caption.high < lid) 1f else 0f
        if (still) { shown = if (mood != null) 1f else 0f; mix = 1f; runs = if (mood == Overlay.Mood.WORKING) 1f else 0f; caption.wide = caption.want; free = clear }
        else {
            t += dt
            free += (clear - free) * min(1f, dt * 14f)
            shown = (shown + (if (mood != null) dt else -dt) * 4f).coerceIn(0f, 1f)
            val want = when (mood) {
                Overlay.Mood.LISTENING -> .25f + .75f * level
                Overlay.Mood.TALKING -> .45f + .4f * sin(t * 9f) * sin(t * 3.7f) // speech-like, the engine gives no level
                Overlay.Mood.WAITING -> .4f + .3f * sin(t * 3f)
                else -> .25f
            }
            swell += (want - swell) * min(1f, dt * 10f)
            mix = min(1f, mix + dt * 3f)
            flow = (flow + dt * when (mood) { Overlay.Mood.LISTENING -> .09f + .12f * swell; Overlay.Mood.TALKING -> .11f; else -> .045f }) % 1f
            run = (run + dt * .17f) % 1f
            runs += ((if (mood == Overlay.Mood.WORKING) 1f else 0f) - runs) * min(1f, dt * 5f)
            caption.wide += (caption.want - caption.wide) * min(1f, dt * 13f)
        }
        for (i in 0..3) hue[i] = if (mix < 1) ColorUtils.blendARGB(from[i], to[i], mix) else to[i]
        pour?.let { p ->
            if (p.began == 0L) p.began = now
            if (now - p.began >= p.ms || still) { pour = null; p.then() }
        }
        beat.fast = pour != null
        invalidate()
        if (idle()) { beat.stop(); post(onIdle) }
        else if (still) { beat.stop(); if (marks.isNotEmpty() || ripples.isNotEmpty()) postDelayed(later, 250) }
        else if (!moves(now)) { beat.stop(); postDelayed(later, marks.minOf { it.at } + KEEP_MS - now + 1) }
    }

    // ---------- What to show ----------

    fun mood(m: Overlay.Mood?, words: String) {
        if (m != null) {
            if (m != mood) { from = hue.copyOf(); to = hues(context, m); mix = if (shown == 0f) 1f else 0f }
            said = words
            caption.set(words, m == Overlay.Mood.LISTENING, if (m == Overlay.Mood.WAITING || m == Overlay.Mood.LISTENING) to[0] else to[1], width)
            if (shown == 0f) caption.wide = caption.want
        }
        mood = m
        wake()
    }

    fun add(m: Mark) { marks += Drawn(m, SystemClock.uptimeMillis()); wake() }
    fun ripple(x: Float, y: Float) { ripples += Triple(x, y, SystemClock.uptimeMillis()); wake() }
    internal fun pour(p: Pour) { pour = p; wake() }
    fun wipe() { marks.clear(); invalidate() }
    fun idle() = mood == null && shown <= 0f && marks.isEmpty() && ripples.isEmpty() && pour == null

    /** Where the caption is clear of the status bar and of a camera, and how round the screen's corners are. */
    private fun room() {
        val bars = context.getSystemService(WindowManager::class.java).currentWindowMetrics.windowInsets
            .getInsetsIgnoringVisibility(WindowInsets.Type.statusBars() or WindowInsets.Type.displayCutout())
        top = max(dp(40f), bars.top + dp(8f))
        rim.size(width.toFloat(), height.toFloat(), (if (Build.VERSION.SDK_INT >= 31) rootWindowInsets?.getRoundedCorner(RoundedCorner.POSITION_TOP_LEFT)?.radius?.toFloat() else null) ?: dp(34f))
        caption.set(said, mood == Overlay.Mood.LISTENING, caption.colour, width)
        caption.wide = caption.want
    }

    // ---------- Painting ----------

    override fun onDraw(c: Canvas) {
        val now = SystemClock.uptimeMillis()
        if (shown > 0f) rim.draw(c, hue, shown, swell, t, flow, run, runs)
        // Marks are in screen pixels; the window normally starts at 0,0 but some phones shift it.
        getLocationOnScreen(at)
        c.save()
        c.translate(-at[0].toFloat(), -at[1].toFloat())
        for (r in ripples) ring(c, r.first, r.second, (now - r.third) / RIPPLE_MS.toFloat())
        for (d in marks) mark(c, d, now)
        pour?.draw(c, liquid, now)
        c.restore()
        if (shown > 0f && free > .01f) caption.draw(c, width / 2f, top + caption.high / 2 - (1 - shown) * dp(10f), shown * free)
    }

    /** Where the agent taps: rings, as around a drop that falls into water. */
    private fun ring(c: Canvas, x: Float, y: Float, k: Float) {
        for (i in 0..1) {
            val f = (k - i * .24f) / (1 - i * .24f)
            if (f <= 0 || f >= 1) continue
            val r = dp((if (i == 0) 7f + 32f * (1 - (1 - f).pow(2.4f)) else 5f + 18f * (1 - (1 - f).pow(2f))))
            line.strokeWidth = dp(4.6f * (1 - .5f * f)); line.color = 0xFF050505.toInt(); line.alpha = (80 * (1 - f)).toInt(); c.drawCircle(x, y, r, line)
            line.strokeWidth = dp(3f * (1 - .5f * f)); line.color = 0xFFFF1A3C.toInt(); line.alpha = (255 * (1 - f)).toInt(); c.drawCircle(x, y, r, line)
            line.strokeWidth = dp(1f); line.color = Color.WHITE; line.alpha = (190 * (1 - f)).toInt(); c.drawCircle(x, y, r + dp(.6f), line)
        }
        if (k < .5f) { fill.color = 0xFFFF1A3C.toInt(); fill.alpha = (210 * (1 - 2 * k)).toInt(); c.drawCircle(x, y, dp(8f) * (1 - k), fill) }
    }

    private fun mark(c: Canvas, d: Drawn, now: Long) {
        val age = now - d.at
        val out = 1f - ((age - KEEP_MS) / FADE_MS.toFloat()).coerceIn(0f, 1f)
        var left = d.lengths.sum() * (if (still) 1f else (age / DRAW_MS.toFloat()).coerceIn(0f, 1f))
        for ((p, len) in d.pieces.zip(d.lengths)) {
            if (left <= 0) break
            val part = if (left >= len) p else Path().also { PathMeasure(p, false).getSegment(0f, left, it, true) }
            left -= len
            liner.draw(c, part, d.mark.color, 4.8f, out, glow = true)
        }
        if (d.mark.label.isEmpty()) return
        val pill = d.label ?: Pill(context).also { it.set(d.mark.label, false, d.mark.color, width); it.wide = it.want; d.label = it }
        val half = pill.wide / 2 + dp(8f); val tall = pill.high / 2 + dp(12f)
        pill.draw(c, d.mark.labelX.coerceIn(half, max(half, width - half)), d.mark.labelY.coerceIn(tall, max(tall, height - tall)), out)
    }
}

/** A few words on a capsule of glass, with a bead in the colour of what they are about. */
private class Pill(private val c: Context) {
    private fun dp(v: Float) = Gp.dp(c, v)
    private val glass = GlassDrawable(c, dp(99f), GlassBody.COVER)
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
        color = Gp.color(c, R.color.gp_text_1)
        textSize = min(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_SP, 14f, c.resources.displayMetrics), dp(20f)) // one line is all there is room for
    }
    private val shadow = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Gp.color(c, R.color.gp_lg_cover); setShadowLayer(dp(9f), 0f, dp(3f), Gp.color(c, R.color.gp_fl_shadow)) }
    private val under = Paint(Paint.ANTI_ALIAS_FLAG)
    private val body = thick(c, .6f)
    private val bead = Paint(Paint.ANTI_ALIAS_FLAG)
    private val shape = Path()
    private val box = RectF()
    private var words = ""
    private var given: String? = null
    private var room = 0
    var colour = 0; private set
    val high = text.fontMetrics.let { it.descent - it.ascent } + dp(17f)
    /** How wide it should be for its words, and how wide it is: its owner lets it grow and shrink. */
    var want = 0f; private set
    var wide = 0f

    /** [end]: when they are too long, show how they end. That is what somebody who is speaking wants to see. */
    fun set(s: String, end: Boolean, colour: Int, screen: Int) {
        this.colour = colour
        if (s == given && screen == room) return
        given = s; room = screen
        val most = min(screen - dp(56f), dp(520f)) - dp(42f)
        val t = s.replace('\n', ' ').trim()
        words = if (screen == 0 || text.measureText(t) <= most) t else {
            val part = most - text.measureText("…")
            if (end) "…" + t.takeLast(text.breakText(t, false, part, null)).trimStart() else t.take(text.breakText(t, true, part, null)).trimEnd() + "…"
        }
        want = if (words.isEmpty()) 0f else text.measureText(words) + dp(42f)
    }

    fun draw(canvas: Canvas, x: Float, y: Float, a: Float) {
        if (words.isEmpty() || a <= 0) return
        box.set(x - wide / 2, y - high / 2, x + wide / 2, y + high / 2)
        shape.rewind(); shape.addRoundRect(box, high / 2, high / 2, Path.Direction.CW)
        canvas.save(); canvas.clipOutPath(shape) // only its shadow, or it would show through the glass
        shadow.alpha = (255 * a).toInt(); canvas.drawPath(shape, shadow)
        canvas.restore()
        under.color = body; under.alpha = (Color.alpha(body) * a).toInt(); canvas.drawPath(shape, under)
        glass.setBounds(box.left.roundToInt(), box.top.roundToInt(), box.right.roundToInt(), box.bottom.roundToInt())
        glass.alpha = (255 * a).toInt()
        glass.draw(canvas)
        val at = box.left + dp(17f)
        bead.color = colour; bead.alpha = (70 * a).toInt(); canvas.drawCircle(at, y, dp(6.5f), bead)
        bead.alpha = (255 * a).toInt(); canvas.drawCircle(at, y, dp(3.8f), bead)
        bead.color = Color.WHITE; bead.alpha = (190 * a).toInt(); canvas.drawCircle(at - dp(1.1f), y - dp(1.2f), dp(1.1f), bead)
        canvas.save(); canvas.clipPath(shape) // while it grows, the words are longer than it is
        text.alpha = (255 * a).toInt()
        canvas.drawText(words, box.left + dp(28f), y - (text.fontMetrics.ascent + text.fontMetrics.descent) / 2, text)
        canvas.restore()
    }
}

/**
 * The light around the screen, as if the screen were a pane of glass and somebody shone into its edge: bright at the rim, threads of light
 * where the glass gathers it, and a second, fainter line where the bent part ends. That inner line is never quite still. Shaders do
 * this for every pixel while the glass is Full; else lines with a gradient that turns come close, and where less work is wanted there are
 * only two of them.
 */
private class RimLight(private val ctx: Context, private val dp: Float) {
    private val shader by lazy { if (Build.VERSION.SDK_INT >= 33) runCatching { RimShader(dp) }.onFailure { Log.w("Overlay", "No shader for the frame", it) }.getOrNull() else null }
    private var w = 0f; private var h = 0f; private var round = 0f

    fun size(w: Float, h: Float, round: Float) { this.w = w; this.h = h; this.round = min(round, min(w, h) / 2) }

    /** [swell]: how loud it is, 0..1. [flow]: how far its colours have gone round, [run]: where the two bright spots are that run while it
     *  works, and [runs]: how much of them there is, all 0..1. */
    fun draw(c: Canvas, hue: IntArray, show: Float, swell: Float, t: Float, flow: Float, run: Float, runs: Float) {
        if (w <= 0 || h <= 0) return
        if (Build.VERSION.SDK_INT >= 33 && Glass.tier == GlassTier.FULL && c.isHardwareAccelerated) {
            Trial.begin(ctx, "${Trial.GLASS} light")
            shader?.let { return it.draw(c, w, h, round, hue, show, swell, t, flow, run, runs) }
        }
        lines(c, hue, show, swell, t, flow, run, runs)
    }

    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val corners = Paint(Paint.ANTI_ALIAS_FLAG)
    private val edge = Path()
    private val turn = Matrix()
    private var colours: SweepGradient? = null
    private val made = IntArray(4)
    private val threads by lazy { SweepGradient(0f, 0f, IntArray(13) { if (it % 2 == 0) 0x00FFF2EE else if (it % 4 == 1) 0xD9FFF2EE.toInt() else 0x66FFF2EE }, null) }
    private val runners by lazy {
        val tail = intArrayOf(0x00FFF2EE, 0x1AFFB3A3, 0x66FFC9BC, 0xFFFFF6F2.toInt(), 0x00FFF2EE); val on = floatArrayOf(.12f, .30f, .42f, .492f, .5f)
        SweepGradient(0f, 0f, tail + tail, FloatArray(10) { on[it % 5] + if (it < 5) 0f else .5f })
    }

    private fun lines(c: Canvas, hue: IntArray, show: Float, swell: Float, t: Float, flow: Float, run: Float, runs: Float) {
        if (colours == null || !hue.contentEquals(made)) { colours = SweepGradient(0f, 0f, hue + hue[0], null); hue.copyInto(made) }
        place(colours!!, flow)
        if (round > 0) { // where the screen is less round than it says
            edge.rewind(); edge.fillType = Path.FillType.EVEN_ODD
            edge.addRect(0f, 0f, w, h, Path.Direction.CW); edge.addRoundRect(dp, dp, w - dp, h - dp, round, round, Path.Direction.CW)
            corners.shader = colours; corners.alpha = (255 * show).toInt(); c.drawPath(edge, corners)
        }
        val deep = (10f + 11f * swell) * (1 + .08f * sin(t * 1.9f))
        if (Glass.wish == GlassTier.SOLID) {
            line(c, colours!!, 0f, deep * .6f, 70 * show); line(c, colours!!, 0f, 2.6f, 255 * show)
            if (runs > .01f) { place(runners, run); line(c, runners, .3f, 3.4f, 255 * show * runs) }
            return
        }
        for (i in 0..15) line(c, colours!!, 0f, deep * (1 - i / 16f), (3 + 1.8f * i) * show) // so many, or you would see where each ends
        line(c, colours!!, 0f, 2.6f, 255 * show)
        place(threads, t * .021f)
        line(c, threads, deep * .74f - 1, 3.4f, (30 + 26 * swell) * show)
        line(c, threads, deep * .74f, 1.2f, (110 + 80 * swell) * show)
        place(threads, .4f - t * .013f)
        line(c, threads, .5f, 1.3f, 150 * show)
        if (runs > .01f) { place(runners, run); line(c, runners, .3f, 3.4f, 255 * show * runs); line(c, runners, 0f, deep * .7f, 70 * show * runs) }
    }

    /** Turned [by] a part of a circle from the middle of the top, then stretched to the screen, so that it needs about as long for a long side as for a short one. */
    private fun place(s: SweepGradient, by: Float) {
        turn.setRotate(by * 360 - 90); turn.postScale(w / 2, h / 2); turn.postTranslate(w / 2, h / 2)
        s.setLocalMatrix(turn)
    }

    /** A line [wide] dp thick that begins [gap] dp from the edge. */
    private fun line(c: Canvas, s: SweepGradient, gap: Float, wide: Float, a: Float) {
        val i = (gap + wide / 2) * dp
        paint.shader = s; paint.strokeWidth = wide * dp; paint.alpha = a.toInt().coerceIn(0, 255)
        c.drawRoundRect(i, i, w - i, h - i, max(0f, round - i), max(0f, round - i), paint)
    }
}

@RequiresApi(33)
private class RimShader(private val dp: Float) {
    private val s = RuntimeShader(SOURCE)
    private val paint = Paint().apply { shader = s }

    fun draw(c: Canvas, w: Float, h: Float, round: Float, hue: IntArray, show: Float, swell: Float, t: Float, flow: Float, run: Float, runs: Float) {
        s.setFloatUniform("size", w, h); s.setFloatUniform("bend", max(round, 1f)); s.setFloatUniform("dp", dp)
        s.setFloatUniform("t", t); s.setFloatUniform("flow", flow); s.setFloatUniform("swell", swell); s.setFloatUniform("show", show)
        s.setFloatUniform("run", run); s.setFloatUniform("runs", runs)
        s.setColorUniform("a", hue[0]); s.setColorUniform("b", hue[1]); s.setColorUniform("c", hue[2]); s.setColorUniform("d", hue[3])
        paint.shader = s
        // Only along the edges, and wide enough for the corners: the middle of the screen is not touched at all.
        // Whole pixels, or a line would show where two of these meet.
        val most = ceil(38 * dp)
        val band = ceil(min(max(most, round - max(0f, round - most) * .7f), min(w, h) / 2))
        c.drawRect(0f, 0f, w, band, paint)
        c.drawRect(0f, h - band, w, h, paint)
        c.drawRect(0f, band, most, h - band, paint)
        c.drawRect(w - most, band, w, h - band, paint)
    }

    private companion object {
        const val SOURCE = """
uniform float2 size;
uniform float bend;
uniform float dp;
uniform float t;
uniform float flow;
uniform float swell;
uniform float show;
uniform float run;
uniform float runs;
layout(color) uniform half4 a;
layout(color) uniform half4 b;
layout(color) uniform half4 c;
layout(color) uniform half4 d;

half4 main(float2 p) {
    // How deep in the glass this is, in dp.
    float2 h = size * 0.5;
    float2 m = p - h;
    float2 s = abs(m);
    float2 q = s - h + bend;
    float deep = max(0.0, bend - length(max(q, float2(0.0))) - min(max(q.x, q.y), 0.0)) / dp;

    // How far round, clockwise from the middle of the top, from 0 to 1.
    float along = h.x - bend;
    float arc = bend * 1.5708;
    float side = h.y - bend;
    float u = (q.x > 0.0 && q.y > 0.0) ? along + bend * atan(q.x, q.y) : (q.y > q.x ? min(s.x, along) : along + arc + side - min(s.y, side));
    u /= along + arc + side;
    float k = 0.25 * (m.y < 0.0 ? (m.x > 0.0 ? u : 4.0 - u) : (m.x > 0.0 ? 2.0 - u : 2.0 + u));
    float w = k * 6.28318;

    // The glass ends in a line that is never still. x is 0 at the edge and 1 there.
    float wide = (8.0 + 9.0 * swell) * (1.0 + 0.24 * sin(w * 5.0 + t * 1.9) + 0.17 * sin(w * 9.0 - t * 1.5));
    float x = deep / wide;
    float body = pow(max(0.0, 1.0 - x / 1.7), 2.2);
    float rim = 1.0 - smoothstep(0.7, 2.6, deep);
    float l = (x - 0.9) * 6.0;
    float lip = exp(-l * l);

    // Threads of light, gathered by the bent glass, wandering both ways.
    float n = 0.5 + 0.5 * sin(w * 7.0 + t * 0.8 + 2.4 * sin(w * 3.0 - t * 0.55) + x * 1.4);
    float o = 0.5 + 0.5 * sin(w * 11.0 - t * 1.05 + 1.8 * sin(w * 4.0 + t * 0.4) - x * 1.1);
    float thread = pow(n, 5.0) * 0.75 + pow(o, 7.0) * 0.5;

    // Two bright spots with a tail that run round while it works.
    float one = fract(run - k);
    float two = fract(run + 0.5 - k);
    float tail = runs * (exp(-one * 11.0) * smoothstep(0.0, 0.012, one) + exp(-two * 11.0) * smoothstep(0.0, 0.012, two));

    float f = fract(k - flow) * 4.0;
    half3 col = f < 1.0 ? mix(a.rgb, b.rgb, half(smoothstep(0.0, 1.0, f)))
        : f < 2.0 ? mix(b.rgb, c.rgb, half(smoothstep(0.0, 1.0, f - 1.0)))
        : f < 3.0 ? mix(c.rgb, d.rgb, half(smoothstep(0.0, 1.0, f - 2.0)))
        : mix(d.rgb, a.rgb, half(smoothstep(0.0, 1.0, f - 3.0)));

    float light = clamp(rim * (0.22 + 0.5 * thread) + lip * (0.35 + 0.5 * thread) + body * thread * 0.4 + tail * (0.95 * rim + 0.35 * body), 0.0, 0.92);
    float alpha = clamp(body * (0.40 + 0.18 * swell + 0.22 * thread) + rim * 0.62 + lip * (0.10 + 0.34 * thread) + tail * (0.45 * body + 0.4 * rim), 0.0, 1.0) * show;
    return half4(mix(col, half3(1.0, 0.95, 0.93), half(light)) * half(alpha), half(alpha));
}
"""
    }
}
