package com.ghostprime.connector

import android.animation.Animator
import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.app.Activity
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.BlurMaskFilter
import android.graphics.Canvas
import android.graphics.ColorFilter
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.SweepGradient
import android.graphics.drawable.Animatable
import android.graphics.drawable.Drawable
import android.view.Gravity
import android.view.View
import android.view.animation.LinearInterpolator
import android.view.animation.PathInterpolator
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsCompat.Type

// The Ghost-Prime UI kit in code: Motion board timings, the conic "energy" ring, the live dot and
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
        val d = ContextCompat.getDrawable(tv.context, res)?.mutate() ?: return
        val s = px(tv.context, sizeDp)
        d.setBounds(0, 0, s, s)
        tv.setCompoundDrawablesRelative(d, null, null, null)
    }

    /** Lets the window reach behind the see-through system bars (Android 15 and later insist on it) and keeps
     *  what is in [v], its root, clear of them, of a camera cutout and of the keyboard. */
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

// Motion board: short decisive ease-outs; only the agent loops. Everything here is an Animator,
// so the phone's animator-duration scale applies, and loops don't start at all when animations
// are off (Settings → Accessibility → Remove animations): then states just swap.
object Motion {
    val easeOut = PathInterpolator(0.22f, 1f, 0.36f, 1f)
    val easeIo = PathInterpolator(0.65f, 0f, 0.35f, 1f)
    val spring = PathInterpolator(0.34f, 1.56f, 0.64f, 1f)

    fun on(): Boolean = ValueAnimator.areAnimatorsEnabled()

    /** The ones running now. Whoever starts one ends it when its screen goes, or both stay in memory for good. */
    internal val loops = ArrayList<Animator>()

    /** Messages, rows, notes: opacity 0→1, y 8→0, 240 ms ease-out. */
    fun enter(v: View, delay: Long = 0) {
        if (!on()) return
        v.alpha = 0f
        v.translationY = Gp.dp(v.context, 8f)
        v.animate().alpha(1f).translationY(0f).setStartDelay(delay).setDuration(240).setInterpolator(easeOut).start()
    }

    /** Approval / question cards: y 14→0, scale .97→1, 480 ms spring. */
    fun cardIn(v: View) {
        if (!on()) return
        v.alpha = 0f
        v.translationY = Gp.dp(v.context, 14f)
        v.scaleX = 0.97f; v.scaleY = 0.97f
        v.animate().alpha(1f).translationY(0f).scaleX(1f).scaleY(1f).setDuration(480).setInterpolator(spring).start()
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

    fun fade(v: View, show: Boolean, ms: Long = 480) {
        v.animate().cancel()
        if (show) {
            if (v.visibility != View.VISIBLE) { v.alpha = 0f; v.visibility = View.VISIBLE }
            v.animate().alpha(1f).setDuration(if (on()) ms else 0).setInterpolator(easeOut).start()
        } else if (v.visibility == View.VISIBLE) {
            v.animate().alpha(0f).setDuration(if (on()) ms else 0).setInterpolator(easeOut)
                .withEndAction { v.visibility = View.GONE }.start()
        }
    }

    /** A looping rotation (spinners, orbit). Returns null (static) when animations are off. */
    fun spin(v: View, ms: Long): Animator? {
        if (!on()) return null
        return loop(ObjectAnimator.ofFloat(v, View.ROTATION, 0f, 360f).apply {
            duration = ms
            interpolator = LinearInterpolator()
            repeatCount = ValueAnimator.INFINITE
        })
    }

    /** Idle mark: floats 6% up and back over 4.8 s ease-in-out. */
    fun float(v: View): Animator? {
        if (!on()) return null
        return loop(ObjectAnimator.ofFloat(v, View.TRANSLATION_Y, 0f, -Gp.dp(v.context, 1.7f)).apply {
            duration = 4800
            interpolator = easeIo
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
        })
    }

    fun loop(a: Animator): Animator { loops.add(a); a.start(); return a }
    fun end(a: Animator?) { if (a != null) { a.cancel(); loops.remove(a) } }

    /** The activity left the screen: freeze every loop (no battery spent on nobody). */
    fun pauseLoops() = loops.forEach { it.pause() }
    fun resumeLoops() = loops.forEach { it.resume() }
}

/**
 * The kit's conic ring: a rounded-rect stroke filled with a turning sweep gradient. Used for the
 * approval card's moving border (1.5dp). With animations off it stays still.
 */
class GlowRing(
    private val ctx: Context,
    private val strokeDp: Float,
    private val radiusDp: Float,
    private val glowDp: Float,
    private val period: Long,
    private val colors: IntArray,
    private val stops: FloatArray?,
) : Drawable(), Animatable {
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeWidth = Gp.dp(ctx, strokeDp) }
    private val glow = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        style = Paint.Style.STROKE
        strokeWidth = Gp.dp(ctx, glowDp)
        if (glowDp > 0) maskFilter = BlurMaskFilter(Gp.dp(ctx, 8f), BlurMaskFilter.Blur.NORMAL)
    }
    private val rect = RectF()
    private val m = Matrix()
    private var angle = 0f
    private var breathe = 0.85f
    private var turn: ValueAnimator? = null
    private var pulse: ValueAnimator? = null

    override fun draw(canvas: Canvas) {
        val b = bounds
        if (b.isEmpty) return
        val sweep = SweepGradient(b.exactCenterX(), b.exactCenterY(), colors, stops)
        m.setRotate(angle, b.exactCenterX(), b.exactCenterY())
        sweep.setLocalMatrix(m)
        val r = Gp.dp(ctx, radiusDp)
        if (glowDp > 0) {
            glow.shader = sweep
            glow.alpha = (255 * breathe).toInt()
            val gi = glow.strokeWidth / 2
            rect.set(b.left + gi, b.top + gi, b.right - gi, b.bottom - gi)
            canvas.drawRoundRect(rect, r, r, glow)
        }
        paint.shader = sweep
        val i = paint.strokeWidth / 2
        rect.set(b.left + i, b.top + i, b.right - i, b.bottom - i)
        canvas.drawRoundRect(rect, r - i, r - i, paint)
    }

    override fun start() {
        if (turn != null || !Motion.on()) return
        turn = ValueAnimator.ofFloat(0f, 360f).apply {
            duration = period
            interpolator = LinearInterpolator()
            repeatCount = ValueAnimator.INFINITE
            addUpdateListener { angle = it.animatedValue as Float; invalidateSelf() }
        }.also { Motion.loop(it) }
        if (glowDp > 0) pulse = ValueAnimator.ofFloat(0.5f, 0.95f).apply {
            duration = 2400
            interpolator = Motion.easeIo
            repeatCount = ValueAnimator.INFINITE
            repeatMode = ValueAnimator.REVERSE
            addUpdateListener { breathe = it.animatedValue as Float }
        }.also { Motion.loop(it) }
    }

    override fun stop() {
        Motion.end(turn); Motion.end(pulse)
        turn = null; pulse = null
    }

    override fun isRunning() = turn != null
    override fun setAlpha(alpha: Int) { paint.alpha = alpha; invalidateSelf() }
    override fun setColorFilter(colorFilter: ColorFilter?) { paint.colorFilter = colorFilter; invalidateSelf() }
    @Deprecated("Deprecated in Java")
    override fun getOpacity() = PixelFormat.TRANSLUCENT

    companion object {
        /** The approval card's border (.gp-approve-ring): crimson-ember, one turn per 3.2 s. */
        fun approval(c: Context, radiusDp: Float): GlowRing {
            val la = Gp.color(c, R.color.gp_line_accent)
            val a = Gp.color(c, R.color.gp_accent)
            val a2 = Gp.color(c, R.color.gp_accent_2)
            val e = Gp.color(c, R.color.gp_ember)
            return GlowRing(c, 1.5f, radiusDp, 0f, 3200,
                intArrayOf(la, a, 0xFFFFD0C2.toInt(), e, la, la, a2, a, la),
                floatArrayOf(0f, 0.14f, 0.21f, 0.27f, 0.44f, 0.56f, 0.70f, 0.84f, 1f))
        }
    }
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
        val col = Gp.color(context, colorRes)
        ring.background.setTint(col)
        dot.background.setTint(col)
    }

    fun live(on: Boolean) {
        Motion.end(ping); ping = null
        ring.scaleX = 1f; ring.scaleY = 1f; ring.alpha = if (on) 0.6f else 0f
        if (on && Motion.on()) {
            ping = Motion.loop(ValueAnimator.ofFloat(0f, 1f).apply {
                duration = 1600
                interpolator = Motion.easeOut
                repeatCount = ValueAnimator.INFINITE
                addUpdateListener {
                    val f = it.animatedValue as Float
                    val s = 0.6f + 1.7f * f
                    ring.scaleX = s; ring.scaleY = s; ring.alpha = 0.9f * (1 - f)
                }
            })
        }
    }
}
