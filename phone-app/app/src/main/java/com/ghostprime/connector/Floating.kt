package com.ghostprime.connector

import android.annotation.SuppressLint
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.BlendMode
import android.graphics.BlendModeColorFilter
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ComposeShader
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.SweepGradient
import android.os.PowerManager
import android.view.Choreographer
import android.view.View
import androidx.core.graphics.ColorUtils
import androidx.core.graphics.PathParser
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

// What the pieces share that float over other apps: the ghost and its card (GhostPet.kt), the light around the screen (Overlay.kt)
// and the pen (PenView.kt).
//
// They lie in windows of their own, and a window can't see what is behind it, so their glass is painted: GlassBody.COVER, dense
// enough for its words to be read over any app. Android 12 could blur what is behind a window (FLAG_BLUR_BEHIND), but it blurs the
// whole screen: the very app the user asks about, and the picture of it that the AI gets.

/**
 * Whether anybody can see the screen. A view by itself doesn't know: [View.onScreenStateChanged] counts a dark screen that shows only the time
 * as on, and doesn't say how it is when a window appears. Night and Day, for one, change while the screen is off.
 */
internal object Screen : BroadcastReceiver() {
    private val all = ArrayList<(Boolean) -> Unit>()
    private var lit = true

    fun on(c: Context) = c.applicationContext.getSystemService(PowerManager::class.java).isInteractive

    /** Calls [f] now and whenever that changes, until [forget]. Main thread only. */
    fun watch(c: Context, f: (Boolean) -> Unit) {
        if (all.isEmpty()) {
            c.applicationContext.registerReceiver(this, IntentFilter(Intent.ACTION_SCREEN_ON).apply { addAction(Intent.ACTION_SCREEN_OFF) })
            lit = on(c)
        }
        all += f
        f(lit)
    }

    fun forget(c: Context, f: (Boolean) -> Unit) { if (all.remove(f) && all.isEmpty()) c.applicationContext.unregisterReceiver(this) }

    fun look(c: Context) {
        val now = on(c)
        if (now == lit) return
        lit = now
        for (f in all.toList()) f(now)
    }

    override fun onReceive(c: Context, i: Intent) = look(c)
}

/**
 * Calls [tick] with the seconds since the last time, 30 times a second at most. That is smooth enough for light that wanders, and leaves
 * a slow phone's power to the app underneath. It runs until it is stopped, so whoever starts it stops it when the window goes. In the dark it
 * waits: Android goes on counting frames then.
 */
internal class Beat(private val c: Context, private val tick: (Float) -> Unit) : Choreographer.FrameCallback {
    /** Every frame, for as long as something swings or follows a finger. */
    var fast = false
    var running = false
        private set
    private var last = 0L
    private val screen = { lit: Boolean -> pause(); if (lit) next(0) }

    fun start() {
        if (running) return
        running = true
        all += this
        Screen.watch(c, screen)
    }

    fun stop() {
        if (!running) return
        running = false
        all -= this
        Screen.forget(c, screen)
        pause()
    }

    private fun pause() { last = 0; Choreographer.getInstance().removeFrameCallback(this) }

    override fun doFrame(now: Long) {
        if (!running) return
        if (!fast && last != 0L && now - last < GAP) return next(0)
        val dt = if (last == 0L) 0f else min(now - last, 100_000_000L) / 1e9f
        last = now
        tick(dt)
        if (running) next(if (fast) 0 else 25) // the screen may draw 120 times a second: sleep through most of those frames
    }

    private fun next(ms: Long) = Choreographer.getInstance().postFrameCallbackDelayed(this, ms)

    companion object {
        /** A hair less than a thirtieth of a second, because no screen is exact. */
        private const val GAP = 32_500_000L
        /** The ones running now. Main thread only. */
        internal val all = ArrayList<Beat>()
    }
}

/** What the light of a mood is made of, in the order it runs through it. The ghost and the frame around the screen share it. */
internal fun hues(c: Context, m: Overlay.Mood): IntArray = c.resources.getIntArray(when (m) {
    Overlay.Mood.WAITING -> R.array.gp_fl_waiting
    Overlay.Mood.LISTENING -> R.array.gp_fl_listening
    Overlay.Mood.TALKING -> R.array.gp_fl_talking
    Overlay.Mood.WORKING -> R.array.gp_fl_working
})

private fun clear(colour: Int) = colour and 0xFFFFFF
private fun ease(x: Float) = x.coerceIn(0f, 1f).let { it * it * (3 - 2 * it) }

/** Two soft lights of the accent. Nothing shows through painted glass, so it has them inside, like the app's wall behind its glass. */
internal class Lights(c: Context) {
    private val both = listOf(R.color.gp_fl_bloom_1, R.color.gp_fl_bloom_2).map { id ->
        val b = Gp.color(c, id)
        Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = RadialGradient(0f, 0f, 1f, intArrayOf(b, ColorUtils.setAlphaComponent(b, Color.alpha(b) / 3), clear(b)), floatArrayOf(0f, .5f, 1f), Shader.TileMode.CLAMP) }
    }
    private val at = Matrix()

    /** Over all of [b], with corners of [r] pixels. */
    fun draw(c: Canvas, b: RectF, a: Float = 1f, r: Float = 0f) {
        val far = b.width() * .62f
        at.setScale(far, min(far, b.height() * .9f)); at.postTranslate(b.left + b.width() * .06f, b.top); both[0].shader.setLocalMatrix(at)
        at.setScale(far, min(far, b.height() * .95f)); at.postTranslate(b.right, b.top + b.height() * 1.04f); both[1].shader.setLocalMatrix(at)
        for (p in both) { p.alpha = (255 * a).toInt(); c.drawRoundRect(b, r, r, p) }
    }
}

/** A piece of painted glass. */
@SuppressLint("ViewConstructor")
internal class Cover(c: Context, round: Float) : GlassLayout(c) {
    private val dp = Gp.dp(c, 1f)
    /** COVER alone lets a tenth through: enough for the app's words to show between these. */
    private val under = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = thick(c, .6f) }
    private val lights = Lights(c)
    private val box = RectF()
    private val at = Matrix()

    init { glass.body = GlassBody.COVER; glass.lift = 9f; glass.radius = round }

    /** It needs you: light runs around its rim, as on the app's own card that needs a yes. With animations off it stays where it is. */
    var calls = false
        set(on) { if (on != field) { field = on; turn(); invalidate() } }
    private var angle = 0f
    private val beat = Beat(c) { if (Motion.on()) { angle = (angle + it * 360 / 3.2f) % 360; invalidate() } else turn() }
    private val light by lazy {
        val (line, a, ember, deep) = listOf(R.color.gp_line_accent, R.color.gp_accent, R.color.gp_ember, R.color.gp_accent_2).map { Gp.color(context, it) }
        SweepGradient(0f, 0f, intArrayOf(line, a, 0xFFFFD0C2.toInt(), ember, line, line, deep, a, line), floatArrayOf(0f, .14f, .21f, .27f, .44f, .56f, .70f, .84f, 1f))
    }
    private val rim by lazy { Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; shader = light } }

    private fun turn() { if (calls && isAttachedToWindow && Motion.on()) beat.start() else beat.stop() }
    override fun onAttachedToWindow() { super.onAttachedToWindow(); turn() }
    override fun onDetachedFromWindow() { beat.stop(); super.onDetachedFromWindow() }

    override fun onDraw(canvas: Canvas) {
        val i = 1.4f * dp // the light on the rim stays as it is
        val round = min(glass.radius, height / 2f)
        box.set(i, i, width - i, height - i)
        canvas.drawRoundRect(box, round - i, round - i, under)
        super.onDraw(canvas)
        lights.draw(canvas, box, r = round - i)
        if (!calls) return
        at.setRotate(angle); at.postTranslate(width / 2f, height / 2f)
        light.setLocalMatrix(at)
        for (wide in 0..1) { // what falls into the glass, then the light itself
            rim.strokeWidth = (if (wide == 0) 6f else 1.7f) * dp; rim.alpha = if (wide == 0) 46 else 255
            val o = rim.strokeWidth / 2
            canvas.drawRoundRect(o, o, width - o, height - o, round - o, round - o, rim)
        }
    }
}

/** The body of painted glass, for a layer under it: [a] of the light that it lets through goes too. */
internal fun thick(c: Context, a: Float) = ColorUtils.setAlphaComponent(Gp.color(c, R.color.gp_lg_cover), (255 * a).toInt())

/**
 * Draws lines of coloured glass: a shade that keeps them readable on any app, their colour, and the light on them from the upper left. Ghost's
 * own drawings and your pen look the same.
 */
internal class Liner(c: Context) {
    private val dp = Gp.dp(c, 1f)
    private val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }

    /** [wide] in dp. [a] from 0 to 1. [glow] costs one more line. */
    fun draw(c: Canvas, path: Path, colour: Int, wide: Float = 5f, a: Float = 1f, glow: Boolean = false) {
        if (glow) line(c, path, colour, wide * 2.7f, .17f * a)
        line(c, path, ColorUtils.blendARGB(colour, Color.BLACK, .74f), wide + 2.8f, .55f * a)
        line(c, path, colour, wide, a)
        c.save()
        c.translate(-.17f * wide * dp, -.21f * wide * dp)
        line(c, path, Color.WHITE, wide * .22f, .66f * a)
        c.restore()
    }

    private fun line(c: Canvas, path: Path, colour: Int, wide: Float, a: Float) {
        p.color = colour; p.alpha = (255 * a).toInt(); p.strokeWidth = wide * dp
        c.drawPath(path, p)
    }
}

/**
 * The ghost: a drop of glass with the mark in it. What it is doing shows in the glass. It breathes while it has nothing to do, the light
 * in its rim swells with your voice and runs round while it works, it pulses amber when it needs you, and turns green or red when a task is over.
 * It clings to the edge of the screen it rests on and sinks into it when it dozes. Pulled, it gets longer that way, and it swings back.
 *
 * Everything is painted in units of a 68th of the view, so it can have any size. The paints are made once; a frame only moves them.
 */
internal class GhostDrop(c: Context) : View(c) {
    private val day = resources.getBoolean(R.bool.gp_light_bars)
    private fun col(id: Int) = Gp.color(context, id)

    // ----- What it shows -----

    /** Null while it has nothing to do. */
    var mood: Overlay.Mood? = null
        set(m) {
            if (m == field) return
            field = m
            if (m != null) { val h = hues(context, m); was = now; now = Light(h, accent(m, h)); mix = 0f }
            go()
        }
    /** How loud you are, from 0 to 1. */
    var level = 0f
    /** The side of the screen it clings to: -1 for the left, 1 for the right, 0 for none. */
    var edge = 0
        set(e) { if (e != field) { field = e; go() } }
    var dozing = false
        set(d) { if (d != field) { field = d; go() } }

    private fun accent(m: Overlay.Mood, h: IntArray) = if (m == Overlay.Mood.WAITING || m == Overlay.Mood.LISTENING) h[0] else h[1]

    /** It is being moved this fast, in pixels a second. */
    fun pull(vx: Float, vy: Float) {
        if (!Motion.on()) return
        val v = hypot(vx, vy)
        val far = min(1f, v / (900 * unit)) * PULL
        toX = if (v == 0f) 0f else vx / v * far
        toY = if (v == 0f) 0f else vy / v * far
        beat.fast = true
        go()
    }

    /** Look here: something came. Or with a [push] down: something fell into it. */
    fun hop(push: Float = -185f) { if (Motion.on()) { jumpV = push; beat.fast = true; go() } }

    /** Its circle in the view, for what comes out of it. */
    fun ball(): RectF {
        val u = min(width, height) / 68f
        val x = if (edge < 0) BESIDE * u else if (edge > 0) width - BESIDE * u else width / 2f
        return RectF(x - ROUND * u, height / 2f - ROUND * u, x + ROUND * u, height / 2f + ROUND * u)
    }

    /** The task is over. */
    fun done(ok: Boolean) {
        flashColour = col(if (ok) R.color.gp_fl_done else R.color.gp_fl_failed)
        flash = 1f
        if (!Motion.on()) postDelayed({ flash = 0f; invalidate() }, 1500)
        go()
    }

    // ----- Moving -----

    private val beat = Beat(c) { tick(it) }
    private var t = 0f
    private var sleep = 0f
    private var cling = 0f
    private var mix = 1f
    private var loud = 0f
    private var glow = 0f
    private var flash = 0f
    private var flashColour = 0
    // How far it is out of shape, and how fast that changes: pulled sideways and along, and up in a jump. In units.
    private var toX = 0f; private var toY = 0f
    private var x = 0f; private var y = 0f; private var vx = 0f; private var vy = 0f
    private var jump = 0f; private var jumpV = 0f
    private var run = 0f // how far the light has gone round

    private val unit get() = max(1f, min(width, height) / 68f)

    private fun go() {
        if (!isAttachedToWindow || !isShown) return
        if (Motion.on()) beat.start() else { rest(); invalidate() }
    }

    /** Where everything ends up. With animations off that is all there is to see. */
    private fun rest() {
        sleep = if (dozing) 1f else 0f
        cling = if (edge != 0) 1f else 0f
        mix = 1f
        glow = if (mood != null) .8f else 0f
        loud = 0f; x = 0f; y = 0f; vx = 0f; vy = 0f; jump = 0f; jumpV = 0f; toX = 0f; toY = 0f
        alpha = 1 - .26f * sleep
    }

    private fun tick(dt: Float) {
        if (!Motion.on()) { beat.stop(); go(); return } // switched off just now
        t += dt
        fun near(from: Float, to: Float, speed: Float) = from + (to - from) * (1 - exp(-speed * dt))
        var left = dt
        while (left > 0) { // small steps, or the springs would run away on a slow phone
            val s = min(left, .008f); left -= s
            vx += ((toX - x) * STIFF - vx * DAMP) * s; x += vx * s
            vy += ((toY - y) * STIFF - vy * DAMP) * s; y += vy * s
            jumpV += (-jump * STIFF - jumpV * DAMP * .8f) * s; jump += jumpV * s
        }
        toX = near(toX, 0f, 11f); toY = near(toY, 0f, 11f) // a finger that rests pulls no more
        val swings = hypot(toX, toY) + hypot(x, y) + hypot(vx, vy) / 20 + abs(jump) + abs(jumpV) / 20 > .15f
        sleep = near(sleep, if (dozing) 1f else 0f, if (dozing) 3.2f else 9f)
        cling = near(cling, if (edge != 0) 1f else 0f, if (edge != 0) 9f else 26f)
        mix = min(1f, mix + dt * 3.4f)
        loud = near(loud, level, 13f)
        glow = near(glow, when (mood) {
            null -> 0f
            Overlay.Mood.LISTENING -> .62f + .38f * loud
            Overlay.Mood.TALKING -> .7f + .3f * sin(t * 9f) * sin(t * 3.7f) // speech-like: the voice gives no level
            Overlay.Mood.WAITING -> .68f + .32f * sin(t * 3.1f)
            Overlay.Mood.WORKING -> .85f
        }, 8f)
        flash = max(0f, flash - dt / 1.7f)
        run = (run + dt * when (mood) { Overlay.Mood.WORKING -> 215f; Overlay.Mood.LISTENING -> 95f + 60 * loud; else -> 60f }) % 360
        beat.fast = swings
        alpha = 1 - .26f * sleep
        invalidate()
        if (dozing && mood == null && sleep > .99f && !swings && flash == 0f && glow < .01f) { rest(); beat.stop() } // no battery spent on nobody
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); rest(); go() }
    override fun onDetachedFromWindow() { beat.stop(); super.onDetachedFromWindow() }
    override fun onScreenStateChanged(state: Int) { super.onScreenStateChanged(state); Screen.look(context) } // sooner than the broadcast
    override fun onVisibilityChanged(v: View, visibility: Int) { super.onVisibilityChanged(v, visibility); if (isAttachedToWindow) { if (isShown) go() else beat.stop() } }

    init { importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO } // what it is and does is said by the window it is in

    // ----- Painting -----

    private class Light(h: IntArray, val main: Int) {
        val ring = SweepGradient(0f, 0f, h + h[0], null)
        /** The same light around the drop. It is turned with the canvas. */
        val around = ComposeShader(SweepGradient(0f, 0f, h + h[0], null), ball(0f, 0f, 34f, intArrayOf(0, 0, -1, 0x4DFFFFFF, 0x12FFFFFF, 0), floatArrayOf(0f, .60f, .755f, .835f, .90f, .95f)), BlendMode.DST_IN)
    }
    private var now = Light(hues(c, Overlay.Mood.WORKING), col(R.color.gp_accent))
    private var was = now
    private val turn = Matrix()

    private fun fill(s: Shader? = null) = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = s }
    private fun line(wide: Float, s: Shader? = null) = fill(s).apply { style = Paint.Style.STROKE; strokeWidth = wide; strokeCap = Paint.Cap.ROUND }
    private fun sweep(vararg stops: Pair<Float, Int>) = SweepGradient(0f, 0f, stops.map { it.second }.toIntArray(), stops.map { it.first }.toFloatArray())

    private val white = Color.WHITE
    // It has faded before it gets to the edge of the view, also when the drop swells: cut off, it would show how big the view is.
    private fun soft(colour: Int, r: Float) = fill(ball(0f, 0f, r, IntArray(6) { ColorUtils.setAlphaComponent(colour, (Color.alpha(colour) * SOFT[it]).toInt()) }, floatArrayOf(0f, 23.1f / r, 25.8f / r, 28.4f / r, .94f, 1f)))
    private val shadow = soft(col(R.color.gp_fl_shadow), 32f)
    private val halo = soft(white, 32.4f)
    private val body = fill(ball(-9f, -15f, 46f, intArrayOf(col(R.color.gp_fl_drop_lit), col(R.color.gp_fl_drop), col(R.color.gp_fl_drop_deep)), floatArrayOf(0f, .5f, 1f)))
    private val stain = fill(ball(0f, 6f, 34f, intArrayOf(white, 0x8CFFFFFF.toInt()), null))
    private val gather = fill(ball(0f, 0f, 1f, intArrayOf(white, 0x59FFFFFF, clear(white)), floatArrayOf(0f, .45f, 1f)).apply {
        setLocalMatrix(Matrix().apply { setScale(17f, 12f); postRotate(-38f); postTranslate(9.5f, 13.5f) })
    })
    private val wall = col(R.color.gp_fl_drop_wall).let { w -> fill(ball(0f, 0f, 26f, intArrayOf(clear(w), clear(w), w, ColorUtils.setAlphaComponent(w, Color.alpha(w) / 2)), floatArrayOf(0f, .66f, .93f, 1f))) }
    private val gloss = col(R.color.gp_fl_gloss)
    private val shine = fill(LinearGradient(-19f, -17f, -4f, -2f, gloss, clear(gloss), Shader.TileMode.CLAMP))
    private val back = col(R.color.gp_fl_back).let { b -> fill(LinearGradient(18f, 18f, 7f, 7f, b, clear(b), Shader.TileMode.CLAMP)) }
    private val hi = col(R.color.gp_lg_hi); private val lo = col(R.color.gp_lg_lo)
    private val rim = ColorUtils.blendARGB(lo, hi, .42f).let { m -> line(1.35f, sweep(0f to m, .125f to ColorUtils.blendARGB(m, hi, .7f), .27f to lo, .42f to lo, .625f to hi, .80f to m, .9f to lo, 1f to m)) }
    private val ring = line(2f)
    private val around = fill()
    private val comet = line(2.5f, sweep(0f to 0x99FFE3D8.toInt(), .02f to 0x00FFE3D8, .5f to 0x00FF4D2E, .80f to 0x99FF5A3C.toInt(), .95f to 0xFFFFC9B5.toInt(), .985f to 0xFFFFF6F2.toInt(), 1f to 0x99FFE3D8.toInt()))
    private val mark = fill(LinearGradient(0f, 2.5f, 0f, 29.3f, intArrayOf(col(R.color.gp_fl_mark_1), col(R.color.gp_fl_mark_2), col(R.color.gp_fl_mark_3)), floatArrayOf(0f, .42f, 1f), Shader.TileMode.CLAMP))
    private val under = fill().apply { color = if (day) 0x264C0209 else 0x52000000 }
    private val glint = line(.8f).apply { color = 0x9EFFFFFF.toInt() }
    private val eyes = fill()
    private val eye = col(R.color.gp_fl_eye)
    private val shape = Path()
    private val own = col(R.color.gp_fl_gather)
    private var painted = 0 // the colours the stain, the halo and the light inside have now
    private var gathered = 0

    private fun paint(state: Int, inside: Int) {
        if (state != painted) { painted = state; stain.colorFilter = BlendModeColorFilter(state or (255 shl 24), BlendMode.SRC_IN); halo.colorFilter = stain.colorFilter }
        if (inside != gathered) { gathered = inside; gather.colorFilter = BlendModeColorFilter(inside or (255 shl 24), BlendMode.SRC_IN) }
    }

    override fun onDraw(canvas: Canvas) {
        val u = min(width, height) / 68f
        if (u == 0f) return
        val awake = 1 - sleep
        val breath = sin(t * 1.31f) * awake // one in 4.8 seconds
        val stuck = ease(cling)
        // Beside the edge it hangs on by a thin neck. Asleep it sinks in, and only a dome is left.
        val out = BESIDE + (12.5f - BESIDE) * ease(sleep) * stuck
        val fromWall = 34f + (out - 34f) * stuck
        val size = 1f + .014f * breath + (if (mood == Overlay.Mood.LISTENING) .04f * loud else 0f) - .06f * sleep
        val lean = edge.takeIf { it != 0 } ?: side
        if (edge != 0) side = edge

        canvas.save()
        canvas.translate(if (lean > 0) width - fromWall * u else if (lean < 0) fromWall * u else width / 2f, height / 2f + (1.3f * breath * (1 - .7f * min(1f, glow)) + jump) * u)
        canvas.scale(u * size, u * size)

        val alarm = ease(flash * 1.6f)
        val colour = ColorUtils.blendARGB(ColorUtils.blendARGB(was.main, now.main, mix), if (flash > 0) flashColour else now.main, alarm)
        val power = max(glow, alarm)
        paint(ColorUtils.blendARGB(own, colour, min(1f, power * 4)), ColorUtils.blendARGB(own, colour, min(1f, power * 1.3f)))

        // What it is pulled to, up to a sixth longer. The glow stays round and gets weaker then: stretched, it would be cut off at the window's edge.
        val pulled = hypot(x, y)
        val longer = min(.17f, pulled / PULL * .15f)
        val near = 1 - 3 * longer
        canvas.save(); canvas.translate(0f, 1.8f); canvas.drawCircle(0f, 0f, 33f, shadow); canvas.restore()
        halo.alpha = (near * ((if (day) 150 else 190) * power * (1 - .5f * sleep) + if (day) 0f else 26 + 12 * breath)).toInt()
        canvas.drawCircle(0f, 0f, 34f, halo)

        if (longer > .002f) { val a = atan2(y, x) * 180 / PI.toFloat(); canvas.rotate(a); canvas.scale(1 + longer, 1 - longer * .6f); canvas.rotate(-a) }
        if (jump != 0f) (jumpV * .00042f).coerceIn(-.09f, .09f).let { canvas.scale(1 + it, 1 - it) } // it gets slim on its way up and flat when it lands
        outline(lean, fromWall / size, stuck)
        canvas.drawPath(shape, body)
        stain.alpha = ((if (day) 92 + 60 * alarm else 104f) * power).toInt() // green on the rosy glass of the day would be grey
        if (power > .01f) canvas.drawPath(shape, stain)
        gather.alpha = (min(1f, .62f + .1f * breath + .38f * power) * (if (day) 150 else 205)).toInt()
        canvas.drawCircle(0f, 0f, 25.6f, gather)
        canvas.drawCircle(0f, 0f, 25.6f, wall)

        ghost(canvas)

        canvas.drawPath(SHINE, shine)
        canvas.drawPath(BACK, back)
        canvas.drawPath(shape, rim)
        light(canvas, alarm, near)
        canvas.restore()
    }

    private var side = 0 // the edge it was last at: it leaves from there

    /** The light of its mood, in the rim. */
    private fun light(canvas: Canvas, alarm: Float, near: Float) {
        turn.setRotate(run)
        if (glow > .01f) {
            if (mix < 1) round(canvas, was, (1 - mix) * (1 - alarm), near)
            round(canvas, now, mix * (1 - alarm), near)
        }
        if (mood == Overlay.Mood.WORKING && Motion.on()) {
            comet.shader.setLocalMatrix(turn)
            comet.alpha = (255 * min(1f, glow * mix)).toInt()
            canvas.drawPath(shape, comet)
        }
        if (alarm > 0) {
            ring.shader = null; ring.color = flashColour
            rim(canvas, alarm)
        }
    }

    private fun round(canvas: Canvas, l: Light, share: Float, near: Float) {
        val a = min(1f, glow) * share
        l.ring.setLocalMatrix(turn)
        around.shader = l.around; around.alpha = ((if (day) 200 else 235) * a * near).toInt()
        canvas.save(); canvas.rotate(run); canvas.drawCircle(0f, 0f, 34f, around); canvas.restore()
        ring.shader = l.ring
        rim(canvas, a * if (mood == Overlay.Mood.WORKING) .7f else 1f)
    }

    private fun rim(canvas: Canvas, a: Float) {
        ring.strokeWidth = 3.8f; ring.alpha = (70 * a).toInt(); canvas.drawPath(shape, ring)
        ring.strokeWidth = 2f; ring.alpha = (255 * a).toInt(); canvas.drawPath(shape, ring)
    }

    /** The mark hangs in the middle of the glass and follows a little late. */
    private fun ghost(canvas: Canvas) {
        canvas.save()
        canvas.translate(-x * .32f, -y * .32f + .6f)
        canvas.rotate((-x * 1.5f).coerceIn(-14f, 14f) + 7f * sleep * side)
        val s = 1.06f
        canvas.scale(s, s)
        canvas.translate(-16f, -15.9f)
        canvas.save(); canvas.translate(.5f, 1.5f); canvas.drawPath(GHOST, under); canvas.restore()
        canvas.drawPath(GHOST, mark)
        canvas.drawPath(GLINT, glint)
        // It blinks every 6.4 seconds, and its eyes close when it dozes. At work they glow.
        val blink = if (Motion.on()) (1 - abs((t % 6.4f) - 5.9f) / .16f).coerceIn(0f, 1f) else 0f
        val open = max(.1f, (1 - .9f * ease(sleep)) * (1 - .88f * blink) * if (mood == Overlay.Mood.WAITING) 1.12f else 1f)
        eyes.color = eye
        eyes.alpha = if (mood == Overlay.Mood.WORKING) (226 + 29 * sin(t * 10.4f)).toInt() else 255
        canvas.scale(1f, open, 16f, 14.5f)
        canvas.translate(x * .1f, y * .1f)
        canvas.drawPath(EYES, eyes)
        canvas.restore()
    }

    /**
     * The drop's edge: a circle, and at the edge of the screen a neck of glass to it, like a drop of water on a pane. The neck begins and
     * ends in a hollow curve that touches both the wall, which is [edge] away from the middle, and the circle.
     */
    private fun outline(side: Int, edge: Float, stuck: Float) {
        shape.rewind()
        val far = edge + 1.8f // a little beyond the screen's edge, or the light in the rim would turn and run along it
        val gap = max(0f, far - ROUND)
        val f = gap / 2 + (NECK + 3f * sleep - gap / 2) * stuck
        val reach = ROUND + f
        val dx = far - f
        if (side == 0 || stuck < .01f || dx >= reach || f <= 0) { shape.addCircle(0f, 0f, ROUND, Path.Direction.CW); return }
        val h = sqrt(reach * reach - dx * dx)
        val a = atan2(h, dx) * 180 / PI.toFloat() // where curve and circle touch
        val cx = f - far
        shape.moveTo(-far - 3, -h)
        shape.lineTo(-far, -h)
        shape.arcTo(cx - f, -h - f, cx + f, -h + f, 180f, a - 180, false)
        shape.arcTo(-ROUND, -ROUND, ROUND, ROUND, 180 + a, 360 - 2 * a, false)
        shape.arcTo(cx - f, h - f, cx + f, h + f, -a, a - 180, false)
        shape.lineTo(-far - 3, h)
        shape.close()
        if (side > 0) { flip.setScale(-1f, 1f); shape.transform(flip) }
    }
    private val flip = Matrix()

    companion object {
        /** The circle, in units; how far its middle is from the edge it clings to; the hollow of the neck; how far it can be pulled out of shape;
         *  and its springs. */
        private const val ROUND = 26f
        private const val BESIDE = 28.4f
        private const val NECK = 4.6f
        private const val PULL = 11f
        private const val STIFF = 460f
        private const val DAMP = 12.5f
        /** How a shadow or a glow fades outside the circle. */
        private val SOFT = floatArrayOf(1f, 1f, .56f, .25f, .07f, 0f)

        private fun ball(x: Float, y: Float, r: Float, colours: IntArray, stops: FloatArray?) = RadialGradient(x, y, r, colours, stops, Shader.TileMode.CLAMP)

        private fun path(data: String) = PathParser.createPathFromPathData(data)
        /** The mark on its grid of 32, as in ic_ghost.xml, and the light on its head. */
        private val GHOST = path("M16 2.5C9.9 2.5 5.5 7.2 5.5 13.2V28.6L9.1 25.4L12.6 29.3L16 25.8L19.4 29.3L22.9 25.4L26.5 28.6V13.2C26.5 7.2 22.1 2.5 16 2.5Z")
        private val EYES = path("M10 18H13L15 11H12ZM17 18H20L22 11H19Z")
        private val GLINT = path("M8.4 10.4C9.6 7 12.4 4.9 16 4.7")
        /** Where the glass mirrors a window, and the light that comes back from the far side: what is left of a circle when another one lies over it. */
        private fun crescent(r: Float, less: Float, x: Float, y: Float) = Path().apply {
            addCircle(0f, 0f, r, Path.Direction.CW)
            op(Path().apply { addCircle(x, y, less, Path.Direction.CW) }, Path.Op.DIFFERENCE)
        }
        private val SHINE = crescent(23.6f, 23.4f, 3.1f, 4.3f)
        private val BACK = crescent(23.9f, 23.6f, -1.5f, -1.9f)
    }
}
