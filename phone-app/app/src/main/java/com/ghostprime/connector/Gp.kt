package com.ghostprime.connector

import android.animation.Animator
import android.animation.ObjectAnimator
import android.animation.TimeInterpolator
import android.animation.ValueAnimator
import android.app.Activity
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.SweepGradient
import android.graphics.drawable.Animatable
import android.graphics.drawable.Drawable
import android.graphics.drawable.DrawableWrapper
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.animation.AnimationUtils
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsCompat.Type
import androidx.core.view.children
import kotlin.math.max
import kotlin.math.min

// The Ghost-Prime UI kit in code: Motion board timings, the approval card's moving ring, status lights and
// a few view builders shared by the three tabs. Colours always come from res/values(-notnight).
object Gp {
    fun color(c: Context, id: Int) = ContextCompat.getColor(c, id)
    fun dp(c: Context, v: Float) = v * c.resources.displayMetrics.density
    fun px(c: Context, v: Int) = (v * c.resources.displayMetrics.density).toInt()

    fun text(c: Context, style: Int, s: CharSequence = "") = TextView(c, null, 0, style).apply { text = s }

    fun icon(c: Context, res: Int, sizeDp: Int, tint: Int): ImageView = ImageView(c).apply {
        setImageResource(res)
        imageTintList = ColorStateList.valueOf(color(c, tint))
        layoutParams = FrameLayout.LayoutParams(px(c, sizeDp), px(c, sizeDp), Gravity.CENTER)
        importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    /** A compound-drawable icon sized for a button or label. */
    fun lead(tv: TextView, res: Int, sizeDp: Int) {
        val d = Beside(ContextCompat.getDrawable(tv.context, res)?.mutate() ?: return, tv)
        val s = px(tv.context, sizeDp)
        d.setBounds(0, 0, s, s)
        tv.setCompoundDrawablesRelative(d, null, null, null)
    }

    /** Every button in [v] gives under the finger and springs back. */
    fun alive(v: View) {
        if (v.isClickable && v !is EditText && v.stateListAnimator == null) Glass.give(v)
        (v as? ViewGroup)?.children?.forEach { alive(it) }
    }

    /** A status colour as light. By Day the colours are as dark as words must be, and glass or a lamp in them would look brown. */
    fun light(c: Context, colour: Int): Int {
        val hsl = FloatArray(3)
        ColorUtils.colorToHSL(color(c, colour), hsl)
        hsl[2] = max(hsl[2], .44f)
        return ColorUtils.HSLToColor(hsl)
    }

    /** Turns the light of a status on: [v] is all lamp. */
    fun light(v: View, colour: Int) {
        val lamp = v.background as? Lamp ?: Lamp(dp(v.context, 1f)).also { v.background = it }
        lamp.colour = light(v.context, colour)
    }

    /** Lets the window reach behind the see-through system bars (Android 15 and later insist on it) and keeps
     *  what is in [v], its root, clear of them, of a camera cutout and of the keyboard. For a screen that doesn't scroll; the
     *  app's own is a [Stage]. */
    fun edgeToEdge(act: Activity, v: View) {
        WindowCompat.enableEdgeToEdge(act.window)
        val l = v.paddingLeft; val t = v.paddingTop; val r = v.paddingRight; val b = v.paddingBottom
        ViewCompat.setOnApplyWindowInsetsListener(v) { _, all ->
            val i = all.getInsets(Type.systemBars() or Type.displayCutout() or Type.ime())
            v.setPadding(l + i.left, t + i.top, r + i.right, b + i.bottom)
            WindowInsetsCompat.CONSUMED
        }
    }
}

// Motion board: what arrives rises softly into its place; only the agent loops. Everything here is an Animator,
// so the phone's animator-duration scale applies, and loops don't start at all when animations
// are off (Settings → Accessibility → Remove animations): then states just swap.
object Motion {
    val easeOut = PathInterpolator(0.22f, 1f, 0.36f, 1f)
    val easeIo = PathInterpolator(0.65f, 0f, 0.35f, 1f)
    val spring = PathInterpolator(0.34f, 1.56f, 0.64f, 1f)

    fun on(): Boolean = ValueAnimator.areAnimatorsEnabled()

    /** The ones on the app's own screen. Whoever starts one ends it when its screen goes, or both stay in memory for good. */
    internal val loops = ArrayList<Animator>()
    /** Another app is in front. */
    private var away = false

    /** Messages, rows, notes. */
    fun enter(v: View, delay: Long = 0) = rise(v, 14f, 1f, delay)

    /** Cards that want an answer come from further away. */
    fun cardIn(v: View) = rise(v, 28f, .94f, 0)

    private fun rise(v: View, from: Float, size: Float, delay: Long) {
        if (!on()) return
        v.alpha = 0f
        v.translationY = Gp.dp(v.context, from)
        v.scaleX = size; v.scaleY = size
        v.animate().alpha(1f).translationY(0f).scaleX(1f).scaleY(1f).setStartDelay(delay).setDuration(460).setInterpolator(Glass.soft(v.context)).start()
    }

    /** A line that says something new: it rolls up into its place. */
    fun roll(v: View) {
        if (!on()) return
        v.alpha = 0f
        v.translationY = Gp.dp(v.context, 9f)
        v.animate().alpha(1f).translationY(0f).setDuration(320).setInterpolator(Glass.soft(v.context)).start()
    }

    /** Step done: the check springs .5→1, 240 ms. */
    fun pop(v: View) {
        if (!on()) return
        v.scaleX = 0.5f; v.scaleY = 0.5f
        v.animate().scaleX(1f).scaleY(1f).setDuration(240).setInterpolator(spring).start()
    }

    /** Step failed: 2dp shake twice, 240 ms. */
    fun shake(v: View) {
        if (!on()) return
        val d = Gp.dp(v.context, 2f)
        ObjectAnimator.ofFloat(v, View.TRANSLATION_X, 0f, -d, d, -d, d, 0f).setDuration(240).start()
    }

    /** A looping rotation (spinners, orbit). Returns null (static) when animations are off. */
    fun spin(v: View, ms: Long): Animator? {
        if (!on()) return null
        return loop(ValueAnimator.ofFloat(0f, 360f).apply {
            duration = ms
            interpolator = Calm(LinearInterpolator())
            repeatCount = ValueAnimator.INFINITE
            addUpdateListener { if (v.isShown) v.rotation = it.animatedValue as Float } // see Calm
        })
    }

    /** Idle mark: floats 6% up and back over 4.8 s ease-in-out. So slow that seven steps a second are a quarter of a pixel each. */
    fun float(v: View): Animator? {
        if (!on()) return null
        return loop(ObjectAnimator.ofFloat(v, View.TRANSLATION_Y, 0f, -Gp.dp(v.context, 1.7f)).apply {
            duration = 4800
            interpolator = Calm(easeIo, every = 4)
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
        })
    }

    /** What turns among the things that scroll makes the glass over it draw itself again, every time. So loops don't move with every frame
     *  of the screen, 60 or 120 times a second, but only on the [beat], or on [every] so many: in between their value is the same, and then
     *  Android draws nothing. For the same reason nothing turns in a tab that isn't open: Android would draw the whole window again,
     *  although nothing in it looks different. */
    internal class Calm(private val by: TimeInterpolator, private val every: Int = 1) : TimeInterpolator {
        private var last = -1L
        private var value = 0f
        override fun getInterpolation(t: Float): Float {
            val now = beat()
            if (last < 0 || now - last >= every) { last = now; value = by.getInterpolation(t) }
            return value
        }
    }

    private var beats = 0L
    private var struck = 0L

    /** The beat of all loops, 30 times a second. They share it, because each with one of its own they would fill each other's gaps. It is
     *  a little shorter than two frames of 60, three of 90 or four of 120 a second, so that it always takes the same number of them. */
    private fun beat(): Long {
        val now = AnimationUtils.currentAnimationTimeMillis() // the same for everything that moves in this frame
        if (now - struck !in 0L..28L) { struck = now; beats++ }
        return beats
    }

    fun loop(a: Animator): Animator { loops.add(a); a.start(); if (away) a.pause(); return a }
    fun end(a: Animator?) { if (a != null) { a.cancel(); loops.remove(a) } }

    /** The activity left the screen: freeze every loop (no battery spent on nobody). Those that begin now wait, too: while the agent works
     *  in other apps, every step it takes gets its line and its spinner here all the same. */
    fun pauseLoops() { away = true; loops.forEach { it.pause() } }
    fun resumeLoops() { away = false; loops.forEach { it.resume() } }
}

/**
 * The moving border of a card that needs a yes (.gp-approve-ring): crimson and ember light that runs around the rim once in 3.2 s, on
 * corners of [radius] pixels, which are the card's. With animations off it stays still. Put a card that scrolls into a box of its own: the
 * glass that floats over the page looks at how big the parent of what moves is, and with the whole chat for a parent all of it would draw again.
 */
class GlowRing(c: Context, private val radius: Float) : Drawable(), Animatable {
    /** What of its light falls into the glass, line on line until it is brightest at the rim, and the ring itself. */
    private val lines = List(12) { i ->
        val ring = i == 11
        val day = c.resources.getBoolean(R.bool.gp_light_bars) // the same light would look like dirt then
        Paint(Paint.ANTI_ALIAS_FLAG).apply {
            style = Paint.Style.STROKE
            strokeWidth = Gp.dp(c, if (ring) 1.6f else 15f - 1.2f * i)
            alpha = if (ring) 255 else (3 + i) / if (day) 2 else 1
        }
    }
    private val colours = listOf(R.color.gp_line_accent, R.color.gp_accent, R.color.gp_ember, R.color.gp_accent_2).map { Gp.color(c, it) }
        .let { (la, a, e, a2) -> intArrayOf(la, a, 0xFFFFD0C2.toInt(), e, la, la, a2, a, la) }
    private val rect = RectF()
    private val m = Matrix()
    private var sweep: SweepGradient? = null
    private var angle = 0f
    private var turn: ValueAnimator? = null

    override fun onBoundsChange(b: Rect) {
        sweep = SweepGradient(b.exactCenterX(), b.exactCenterY(), colours, floatArrayOf(0f, 0.14f, 0.21f, 0.27f, 0.44f, 0.56f, 0.70f, 0.84f, 1f))
        for (p in lines) p.shader = sweep
    }

    override fun draw(canvas: Canvas) {
        m.setRotate(angle, bounds.exactCenterX(), bounds.exactCenterY())
        (sweep ?: return).setLocalMatrix(m)
        for (n in lines.indices) {
            val i = lines[n].strokeWidth / 2
            rect.set(bounds); rect.inset(i, i)
            canvas.drawRoundRect(rect, radius - i, radius - i, lines[n])
        }
    }

    override fun start() {
        if (turn != null || !Motion.on()) return
        turn = ValueAnimator.ofFloat(0f, 360f).apply {
            duration = 3200
            interpolator = Motion.Calm(LinearInterpolator())
            repeatCount = ValueAnimator.INFINITE
            addUpdateListener {
                val now = it.animatedValue as Float
                if (now != angle && (callback as? View)?.isShown == true) { angle = now; invalidateSelf() }
            }
        }.also { Motion.loop(it) }
    }

    override fun stop() { Motion.end(turn); turn = null }
    override fun isRunning() = turn != null
    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(colorFilter: ColorFilter?) {}
    @Deprecated("Deprecated in Java")
    override fun getOpacity() = PixelFormat.TRANSLUCENT
}

/** The icon of a button right beside its words, which are in the middle. Android leaves it out at the button's edge. */
private class Beside(icon: Drawable, private val tv: TextView) : DrawableWrapper(icon) {
    /** The button says whether it is enabled before it gives its icon the colours for that, and the wrapper alone doesn't say it again. */
    override fun setTintList(tint: ColorStateList?) { super.setTintList(tint); drawable?.state = state }

    override fun draw(canvas: Canvas) {
        val l = tv.layout ?: return super.draw(canvas)
        val rtl = tv.layoutDirection == View.LAYOUT_DIRECTION_RTL
        var by = l.width.toFloat()
        for (i in 0 until l.lineCount) by = min(by, if (rtl) l.width - l.getLineRight(i) else l.getLineLeft(i))
        val n = canvas.save()
        canvas.translate(if (rtl) -by else by, 0f)
        super.draw(canvas)
        canvas.restoreToCount(n)
    }
}

/** A status light: a small lamp in the middle of its glow. */
private class Lamp(private val dp: Float) : Drawable() {
    var colour = 0
        set(c) { if (c != field) { field = c; shape() } }
    private val glow = Paint(Paint.ANTI_ALIAS_FLAG)
    private val core = Paint(Paint.ANTI_ALIAS_FLAG)
    private val shine = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; alpha = 120 }
    private val size get() = min(bounds.width(), bounds.height()) / 2f

    private fun shape() {
        invalidateSelf()
        if (size <= 0) return
        core.color = colour
        glow.shader = RadialGradient(bounds.exactCenterX(), bounds.exactCenterY(), size,
            intArrayOf(ColorUtils.setAlphaComponent(colour, 150), ColorUtils.setAlphaComponent(colour, 60), colour and 0xFFFFFF), floatArrayOf(.36f, .6f, 1f), Shader.TileMode.CLAMP)
    }

    override fun onBoundsChange(b: Rect) = shape()
    override fun draw(canvas: Canvas) {
        val x = bounds.exactCenterX(); val y = bounds.exactCenterY(); val r = size * .42f
        canvas.drawCircle(x, y, size, glow)
        canvas.drawCircle(x, y, r, core)
        canvas.drawCircle(x - r * .3f, y - r * .34f, max(.6f * dp, r * .26f), shine)
    }
    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(f: ColorFilter?) {}
    @Deprecated("Deprecated in Java")
    override fun getOpacity() = PixelFormat.TRANSLUCENT
}

/** The kit's live dot (.gp-live): a glowing dot with a ring that pings outwards every 1.6 s. */
class LiveDot(c: Context) : FrameLayout(c) {
    private val ring = View(c).apply { background = ContextCompat.getDrawable(c, R.drawable.bg_live_ring)?.mutate() }
    private val dot = View(c).apply { background = ContextCompat.getDrawable(c, R.drawable.bg_dot)?.mutate() }
    private var ping: Animator? = null

    init {
        addView(ring, LayoutParams(Gp.px(c, 12), Gp.px(c, 12), Gravity.CENTER))
        addView(dot, LayoutParams(Gp.px(c, 7), Gp.px(c, 7), Gravity.CENTER))
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
    }

    fun tint(colorRes: Int) {
        val col = Gp.light(context, colorRes)
        ring.background.setTint(col)
        dot.background.setTint(col)
    }

    fun live(on: Boolean) {
        Motion.end(ping); ping = null
        ring.scaleX = 1f; ring.scaleY = 1f; ring.alpha = if (on) 0.6f else 0f
        if (on && Motion.on()) {
            ping = Motion.loop(ValueAnimator.ofFloat(0f, 1f).apply {
                duration = 1600
                interpolator = Motion.Calm(Motion.easeOut)
                repeatCount = ValueAnimator.INFINITE
                addUpdateListener {
                    if (!isShown) return@addUpdateListener
                    val f = it.animatedValue as Float
                    val s = 0.6f + 1.7f * f
                    ring.scaleX = s; ring.scaleY = s; ring.alpha = 0.9f * (1 - f)
                }
            })
        }
    }
}
