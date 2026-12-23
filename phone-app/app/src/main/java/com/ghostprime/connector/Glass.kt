package com.ghostprime.connector

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Activity
import android.app.ActivityManager
import android.app.UiModeManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import android.content.IntentFilter
import android.graphics.BlendMode
import android.graphics.BlendModeColorFilter
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.RectF
import android.graphics.RenderEffect
import android.graphics.RenderNode
import android.graphics.RuntimeShader
import android.graphics.Shader
import android.graphics.drawable.Drawable
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.PowerManager
import android.provider.Settings
import android.util.AttributeSet
import android.util.Log
import android.view.FrameMetrics
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.view.ViewTreeObserver
import android.view.Window
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.annotation.RequiresApi
import androidx.core.graphics.ColorUtils
import kotlin.math.ceil
import kotlin.math.max
import kotlin.math.min

// Liquid Glass for Android views: the material of shared/design/liquid-glass.css and .js. Keep the numbers in step.
//
//   GlassBackdrop   what glass looks through to: the wall, and whatever scrolls over it
//   GlassLayout     a LinearLayout made of glass that floats over a backdrop. GlassFrame is a FrameLayout made of it
//   GlassKit.kt     the painted glass of quiet tiles, the wall, tabs with a gliding drop, and how things give and swell
//
// A backdrop records what it shows. Each piece of glass plays that recording once more, moved so that it lines up, into a
// layer of its own, and an effect bends the rim of that layer and frosts its middle. So nothing has to be watched: when
// something scrolls behind the glass, Android draws every layer it appears in again, the glass's too. And when nothing
// changes there, the finished layer is only copied, whatever moves on the glass itself.

/** How much of it is drawn, like data-glass on the web. FULL bends what is behind it (Android 13), FROSTED only blurs it
 *  (Android 12), SOLID is an opaque body with the same light on it. */
enum class GlassTier { SOLID, FROSTED, FULL }

/**
 * How each kind of glass is cut, in dp: KINDS and --lg-fog on the web.
 * [bezel] is how far the curved rim reaches in and [bend] how far it pulls the picture, [frost] the blur in the flat middle
 * and [clear] the one at the rim, [split] the colour fringe there, [fog] the blur where nothing is bent. [deep] glass
 * carries more tint, and [lift] is how high the piece floats: its shadow.
 */
enum class Cut(val bezel: Float, val bend: Float, val frost: Float, val clear: Float, val split: Float, val fog: Float, val deep: Boolean, val lift: Float) {
    BAR(24f, 18f, 8f, 1.8f, .06f, 8f, false, 10f),
    PANEL(34f, 36f, 13f, 2.6f, 0f, 14f, true, 18f),
    SHEET(28f, 24f, 20f, 2.6f, .05f, 22f, true, 24f),
    CHIP(13f, 10f, 5f, 1.2f, .08f, 5f, false, 6f),
}

/** The setting "Liquid glass", and what is drawn because of it. */
object Glass {
    /** What Prefs and [choose] know, the same words as in the other apps: Auto, Full, Frosted, Off. */
    val WORDS = listOf("auto", "full", "frosted", "solid")

    /** What is drawn right now. */
    var tier = GlassTier.SOLID
        private set
    /** The same without asking what the phone can do. SOLID says that less work is wanted, and not just that this Android is too old for more. */
    internal var wish = GlassTier.SOLID
        private set

    /** The user picked one of [WORDS]. Everything on screen changes at once. */
    fun choose(c: Context, quality: String) {
        Prefs.saveGlass(c, quality) // and forgets what Auto had come down to
        settle(c)
    }

    /** Works out the tier again. A backdrop asks for it whenever it comes on screen and when battery saver goes on or off. */
    fun settle(c: Context) {
        if (Trial.fatal(c, Trial.GLASS)) { Prefs.saveGlass(c, "solid"); Prefs.saveGlassDied(c, told = false) } // until somebody picks another one
        val most = if (shaders) GlassTier.FULL else if (Build.VERSION.SDK_INT >= 31) GlassTier.FROSTED else GlassTier.SOLID
        wish = when (Prefs.glass(c)) {
            "full" -> GlassTier.FULL
            "frosted" -> GlassTier.FROSTED
            "solid" -> GlassTier.SOLID
            else -> minOf(guess(c), Prefs.glassAuto(c) ?: GlassTier.FULL)
        }
        val next = minOf(most, wish)
        val changed = next != tier
        tier = next
        for (v in onScreen.toList()) {
            if (v is GlassBackdrop) v.watch()
            if (changed) v.invalidate()
        }
    }

    /** Where Auto starts. Android turns window blur off where the maker found the graphics too weak for it, which is a good hint. */
    private fun guess(c: Context) = when {
        c.getSystemService(ActivityManager::class.java).isLowRamDevice -> GlassTier.SOLID
        c.getSystemService(PowerManager::class.java).isPowerSaveMode -> GlassTier.SOLID
        less(c) -> GlassTier.SOLID
        !windowBlurs(c) -> GlassTier.FROSTED
        else -> GlassTier.FULL
    }

    /** Someone who asked Android for more contrast, or for less blur, doesn't want to look through things. The two settings have no
     *  name of their own before Android 16, but every app may read them. */
    private fun less(c: Context) =
        Build.VERSION.SDK_INT >= 34 && c.getSystemService(UiModeManager::class.java).contrast > .5f ||
            runCatching { Settings.Secure.getInt(c.contentResolver, "high_text_contrast_enabled", 0) == 1 }.getOrDefault(false) ||
            runCatching { Settings.Global.getInt(c.contentResolver, "disable_window_blurs", 0) == 1 }.getOrDefault(false)

    /** Auto only: the frames came too late ([GlassPace]), so one tier less, and for as long as this version is installed. */
    internal fun stepDown(c: Context) {
        if (Prefs.glass(c) != "auto" || tier == GlassTier.SOLID) return
        Prefs.saveGlassAuto(c, GlassTier.entries[tier.ordinal - 1])
        settle(c)
    }

    /** Backdrops and pieces that are attached. */
    internal val onScreen = ArrayList<View>()
    // For GlassTest: walls painted and effects made so far, pieces recorded, and pieces told that something behind them changed. Scrolling
    // must only add to the last.
    internal var walls = 0
    internal var made = 0
    internal var filmed = 0
    internal var nudged = 0

    internal val shaders get() = canShade ?: (Build.VERSION.SDK_INT >= 33 && GlassShaders.work)
    private fun windowBlurs(c: Context) = canBlur ?: (Build.VERSION.SDK_INT >= 31 && c.getSystemService(WindowManager::class.java).isCrossWindowBlurEnabled)
    // What a test says the phone can do. Robolectric's never blurs a window.
    internal var canShade: Boolean? = null
    internal var canBlur: Boolean? = null
}

// ---------- Behind the glass ----------

/**
 * What glass looks through to: the wall, and in it whatever scrolls. Pieces of glass float over it, so they come after it in
 * the same parent (or in a parent that does), never inside it: the recording would have to contain itself. A piece that is put
 * inside all the same turns into a quiet tile.
 */
class GlassBackdrop @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : FrameLayout(c, a) {
    /** Drawn first, over the whole width and height. Null for a backdrop around another one that has a wall already. */
    var wall: Drawable? = null
        set(v) { field = v; v?.setBounds(0, 0, width, tall); invalidate(); pieces { it.again(this) } }

    internal val node = RenderNode("gpBackdrop")
    internal val ready get() = node.hasDisplayList() && isShown
    private var tall = 0
    private var fadeTop = 0
    private var fadeEnd = 0
    private var watch: GlassWatch? = null
    /** The part of it that may look different from the last frame. */
    private val news = RectF()
    private val frame = ViewTreeObserver.OnPreDrawListener {
        for (i in Glass.onScreen.indices) (Glass.onScreen[i] as? GlassPiece)?.glass?.follow(this, news)
        news.setEmpty()
        true
    }
    private val saver = object : BroadcastReceiver() {
        override fun onReceive(c: Context, i: Intent) = Glass.settle(context)
    }

    init {
        val x = c.obtainStyledAttributes(a, R.styleable.GlassBackdrop)
        if (x.getBoolean(R.styleable.GlassBackdrop_gpWall, true)) wall = GlassWall(c)
        x.recycle()
    }

    /** What scrolls dissolves into the wall under the pieces that float at the [top] and the [bottom] (.lg-fade): how far each
     *  of the two reaches in, in pixels. Only with a [GlassWall]. */
    fun fade(top: Int, bottom: Int) {
        if (top == fadeTop && bottom == fadeEnd) return
        fadeTop = top; fadeEnd = bottom
        invalidate()
    }

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        super.onSizeChanged(w, h, ow, oh)
        tall = max(h, if (w == ow) tall else 0) // the wall stands still while the keyboard makes this view shorter
        wall?.setBounds(0, 0, w, tall)
        pieces { it.again(this) }
    }

    // dispatchDraw and not draw: a layout without a background skips draw().
    override fun dispatchDraw(canvas: Canvas) {
        if (!canvas.isHardwareAccelerated) return paint(canvas) // a picture of the view, not the screen
        if (Glass.tier == GlassTier.SOLID || width == 0 || height == 0) { node.discardDisplayList(); return paint(canvas) }
        node.setPosition(0, 0, width, height)
        val rec = node.beginRecording(width, height)
        try { paint(rec) } finally { node.endRecording() }
        canvas.drawRenderNode(node)
    }

    private fun paint(canvas: Canvas) {
        wall?.draw(canvas)
        super.dispatchDraw(canvas)
        (wall as? GlassWall)?.over(canvas, height, fadeTop, fadeEnd)
    }

    /** [target], somewhere in here, changed or moved. It can't show outside its parent, so that is what may look different. */
    override fun onDescendantInvalidated(child: View, target: View) {
        super.onDescendantInvalidated(child, target)
        val box = target.parent as? View
        var at = box
        var x = 0f; var y = 0f
        while (at != null && at !== this) {
            x += at.x; y += at.y
            at = (at.parent as? View)?.also { x -= it.scrollX; y -= it.scrollY }
        }
        if (box == null || box === this || at == null) news.set(0f, 0f, width.toFloat(), height.toFloat())
        else news.union(x, y, x + box.width, y + box.height)
    }

    override fun onAttachedToWindow() {
        super.onAttachedToWindow()
        Glass.onScreen += this
        viewTreeObserver.addOnPreDrawListener(frame)
        val saving = IntentFilter(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
        if (Build.VERSION.SDK_INT >= 33) context.registerReceiver(saver, saving, Context.RECEIVER_NOT_EXPORTED) else context.registerReceiver(saver, saving)
        Glass.settle(context)
        pieces { it.seek() } // some were there before it
    }

    /** Pages take turns, each with a backdrop of its own perhaps: glass over them looks through to the one that is shown. */
    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        if (isAttachedToWindow) pieces { it.seek() }
    }

    /** Back from Android's settings, where someone may have asked for more contrast or less blur. */
    override fun onWindowFocusChanged(hasWindowFocus: Boolean) {
        super.onWindowFocusChanged(hasWindowFocus)
        if (hasWindowFocus) Glass.settle(context)
    }

    private fun pieces(each: (GlassPane) -> Unit) { for (v in Glass.onScreen) if (v is GlassPiece && v.rootView === rootView) each(v.glass) }

    override fun onDetachedFromWindow() {
        Glass.onScreen -= this
        viewTreeObserver.removeOnPreDrawListener(frame)
        context.unregisterReceiver(saver)
        watch?.stop(); watch = null
        for (v in Glass.onScreen) if (v is GlassBackdrop) v.watch() // another one in this window takes over
        val top = rootView
        top.post { for (v in Glass.onScreen) if (v is GlassPiece && v.rootView === top) v.glass.seek() } // later: until this is over, it is still in its place
        node.discardDisplayList()
        super.onDetachedFromWindow()
    }

    /** Auto keeps an eye on the frames of this window for as long as there is a tier to step down from. */
    internal fun watch() {
        val first = Glass.onScreen.firstOrNull { it is GlassBackdrop && it.rootView === rootView } === this // one judge for each window
        val needed = first && Build.VERSION.SDK_INT >= 31 && Prefs.glass(context) == "auto" && Glass.tier != GlassTier.SOLID
        if (!needed) { watch?.stop(); watch = null }
        else if (watch == null) activity(context)?.window?.let { w -> watch = GlassWatch(w) { if (isAttachedToWindow) Glass.stepDown(context) } }
    }

    private tailrec fun activity(c: Context?): Activity? = if (c is Activity) c else activity((c as? ContextWrapper ?: return null).baseContext)
}

/** Tells [GlassPace] about every frame of [window], on a thread of its own. */
private class GlassWatch(private val window: Window, private val tooSlow: () -> Unit) : Window.OnFrameMetricsAvailableListener {
    private val pace = GlassPace()
    private val thread = HandlerThread("glass-pace").apply { start() }

    init { window.addOnFrameMetricsAvailableListener(this, Handler(thread.looper)) }

    override fun onFrameMetricsAvailable(w: Window, m: FrameMetrics, lost: Int) {
        if (m.getMetric(FrameMetrics.FIRST_DRAW_FRAME) == 1L) return
        val total = m.getMetric(FrameMetrics.TOTAL_DURATION)
        val app = APP.sumOf { max(0L, m.getMetric(it)) }
        val due = if (Build.VERSION.SDK_INT >= 31) m.getMetric(FrameMetrics.DEADLINE) else 0
        if (pace.frame(m.getMetric(FrameMetrics.VSYNC_TIMESTAMP), total, due, total - app)) window.decorView.post(tooSlow)
    }

    fun stop() {
        runCatching { window.removeOnFrameMetricsAvailableListener(this) } // throws when the window has forgotten it already
        thread.quitSafely()
    }

    private companion object {
        /** The parts of a frame that are the app's own work, before Android's renderer gets it. */
        val APP = intArrayOf(FrameMetrics.UNKNOWN_DELAY_DURATION, FrameMetrics.INPUT_HANDLING_DURATION, FrameMetrics.ANIMATION_DURATION,
            FrameMetrics.LAYOUT_MEASURE_DURATION, FrameMetrics.DRAW_DURATION)
    }
}

/**
 * Decides whether glass is too much for this phone. A frame is late when it missed the time Android gave it, took longer
 * than [SLOW], and spent most of that in the renderer: a busy app is not the glass's fault. More than a third of the frames
 * late, twice in a row, each time over [SPAN] of real drawing: too much. A single long pause never counts, and neither does
 * the first second, while the shaders are being compiled.
 */
internal class GlassPace {
    private var last = 0L
    private var warm = WARM
    private var asleep = 0
    private var drawn = 0L
    private var frames = 0
    private var late = 0
    private var bad = 0

    /** All in nanoseconds: when the frame began, how long it [took], how long it might, and how much of it was drawing. */
    fun frame(at: Long, took: Long, due: Long, drawing: Long): Boolean {
        val gap = at - last
        last = at
        // The screen stood still, or something held it up. The chips slow down meanwhile, so the next few frames say nothing either.
        if (gap !in 1..PAUSE || took > PAUSE) { asleep = 3; return false }
        if (asleep > 0) { asleep--; return false }
        val spent = min(gap, max(took, FRAME)) // waiting for something to change isn't drawing
        if (warm > 0) { warm -= spent; return false }
        drawn += spent
        frames++
        if (took > max(due, SLOW) && drawing * 2 > took) late++
        if (drawn < SPAN) return false
        bad = if (late * 3 > frames) bad + 1 else 0
        drawn = 0; frames = 0; late = 0
        if (bad < 2) return false
        bad = 0; warm = WARM // the next tier gets the same chance
        return true
    }

    companion object {
        private const val MS = 1_000_000L
        const val FRAME = 17 * MS
        const val SLOW = 20 * MS
        const val PAUSE = 250 * MS
        const val WARM = 1000 * MS
        const val SPAN = 1200 * MS
    }
}

// ---------- The glass ----------

/** A view made of glass. Everything about it is in [glass]. */
interface GlassPiece { val glass: GlassPane }

/** A LinearLayout made of glass. */
open class GlassLayout @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : LinearLayout(c, a), GlassPiece {
    final override val glass = GlassPane(this, a)
    override fun onAttachedToWindow() { super.onAttachedToWindow(); glass.attach() }
    override fun onDetachedFromWindow() { glass.detach(); super.onDetachedFromWindow() }
    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) { super.onSizeChanged(w, h, ow, oh); glass.size() }
    override fun onDraw(canvas: Canvas) = glass.draw(canvas)
    override fun dispatchTouchEvent(e: MotionEvent): Boolean { glass.touch(e); return super.dispatchTouchEvent(e) }
    // A tap between the buttons must not land on what lies underneath. Not isClickable: the agent and TalkBack would list it.
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent) = super.onTouchEvent(e) || true
}

/** A FrameLayout made of glass. */
open class GlassFrame @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : FrameLayout(c, a), GlassPiece {
    final override val glass = GlassPane(this, a)
    override fun onAttachedToWindow() { super.onAttachedToWindow(); glass.attach() }
    override fun onDetachedFromWindow() { glass.detach(); super.onDetachedFromWindow() }
    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) { super.onSizeChanged(w, h, ow, oh); glass.size() }
    override fun onDraw(canvas: Canvas) = glass.draw(canvas)
    override fun dispatchTouchEvent(e: MotionEvent): Boolean { glass.touch(e); return super.dispatchTouchEvent(e) }
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent) = super.onTouchEvent(e) || true
}

/**
 * The glass of one view: the lens, what is painted on it, and the light under the finger. It finds its backdrop by itself.
 * Where it can't look through (no backdrop, Android 11, "Off", a picture drawn in software, a piece too big for the graphics
 * chip) it has a solid body. Inside a backdrop, among what scrolls, and on another piece of glass it is a quiet tile.
 */
class GlassPane internal constructor(private val v: View, a: AttributeSet?) {
    internal val c: Context = v.context
    internal val dp = c.resources.displayMetrics.density

    var cut = Cut.BAR
        set(k) { field = k; float(); recut() }
    /** How high it floats, in dp: its shadow, and what it covers when two pieces overlap. Null for what its cut says. Set this and not the
     *  view's elevation, which is worked out from it. android:elevation in a layout sets it too. */
    var lift: Float? = null
        set(x) { field = x; float() }
    /** Of the corners, in pixels. More than half the height makes a capsule. */
    var radius = 26 * dp
        set(r) { field = r; paint.radius = r; v.invalidateOutline(); recut() }
    /** Left out above and below, in pixels: a slim piece in a view that is 48dp high for the finger. */
    var trim = 0
        set(t) { field = t; size(); v.invalidateOutline() }
    /** Painted glass instead of a lens. Null lets the piece look through its backdrop. */
    var body: GlassBody? = null
        set(b) { field = b; float(); v.invalidate() }
    /** What it looks through to. It takes the nearest one that is drawn before it; set another one before it is attached. */
    var backdrop: GlassBackdrop? = null
        set(b) { field = b; if (v.isAttachedToWindow) seek() }
    /** The whole piece gives when something on it is pressed. */
    var gives = false

    internal val paint = GlassDrawable(c, radius, GlassBody.SOLID)
    /** What it is among the things that scroll, and on other glass. */
    internal var quiet = GlassBody.TILE
    private var behind: GlassBackdrop? = null
    private var inside = false

    init {
        val x = c.obtainStyledAttributes(a, R.styleable.GlassPane)
        cut = Cut.entries[x.getInt(R.styleable.GlassPane_gpCut, 0)]
        radius = x.getDimension(R.styleable.GlassPane_gpRadius, radius)
        trim = x.getDimensionPixelSize(R.styleable.GlassPane_gpTrim, 0)
        gives = x.getBoolean(R.styleable.GlassPane_gpGive, false)
        if (x.hasValue(R.styleable.GlassPane_android_elevation)) lift = x.getDimension(R.styleable.GlassPane_android_elevation, 0f) / dp
        if (x.hasValue(R.styleable.GlassPane_gpBody)) body = GlassBody.entries[x.getInt(R.styleable.GlassPane_gpBody, 0)]
        if (x.hasValue(R.styleable.GlassPane_gpTint)) tint(x.getColor(R.styleable.GlassPane_gpTint, 0), false)
        x.recycle()
        v.setWillNotDraw(false)
        v.clipToOutline = true
        v.outlineProvider = object : ViewOutlineProvider() {
            override fun getOutline(v: View, o: Outline) {
                val h = v.height - 2 * trim
                if (v.width > 0 && h > 0) o.setRoundRect(0, trim, v.width, trim + h, radius.coerceAtMost(min(v.width, h) / 2f))
                o.alpha = .99f // at 1 Android leaves out the shadow under the piece, and a bright sliver shows where that begins
            }
        }
        shade()
    }

    // ----- A state's colour -----

    private var tinting: ValueAnimator? = null

    /** Lays a state's colour into the glass: gp_accent while something runs, gp_warn while it waits for you, gp_success when it is
     *  done, null for none. Text keeps its contrast, because the colour is made dark enough by night and light enough by day. */
    fun tint(colour: Int?, animate: Boolean = true) {
        tinting?.cancel(); tinting = null
        val to = colour ?: paint.tint
        val end = if (colour == null) 0f else 1f
        if (!animate || !Motion.on() || !v.isShown) { paint.tint(to, end); shade(); v.invalidate(); return }
        val from = if (paint.tinted == 0f) to else paint.tint
        val start = paint.tinted
        tinting = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 320
            interpolator = Motion.easeIo
            addUpdateListener {
                val f = it.animatedFraction
                paint.tint(ColorUtils.blendARGB(from, to, f), start + (end - start) * f)
                shade()
                v.invalidate()
            }
            start()
        }
    }

    /** The shadow takes the state's colour too, like light that falls through coloured glass. */
    private fun shade() {
        val s = ColorUtils.blendARGB(Gp.color(c, R.color.gp_lg_shadow), paint.tint or (255 shl 24), paint.tinted * .6f)
        v.outlineSpotShadowColor = s
        v.outlineAmbientShadowColor = s
    }

    // ----- Looking through -----

    /** Pixels of the glass to one of the screen. Everything in it is blurred at least a little, so half of them look the same and cost a quarter. */
    private val q = if (dp >= 1.75f) .5f else 1f
    /** What lies behind, with the effect on it. It reaches further than the piece, so that the blur has something to work with there. */
    private val lens = RenderNode("gpLens")
    /**
     * The finished glass, kept as a picture. When only a part of the screen has to be drawn again, an effect is asked for no more than
     * that part. The rim looks further in than it draws and would find nothing there, so everything that blinks or turns on the glass
     * would tear a hole into it. This layer is always made whole. It also saves the work: a blinking caret only copies it.
     */
    private val slab = RenderNode("gpSlab").apply { setUseCompositingLayer(true, null) }
    private var effect: RenderEffect? = null
    private var effectTier = GlassTier.SOLID
    private var margin = 0
    /** Something about the piece or its backdrop is different, so what is recorded can't be used again. */
    private var stale = true
    private val map = Matrix()
    private val back = Matrix()
    /** The part of the backdrop it sees, with what the blur needs around it. */
    private val area = RectF()
    private val now = FloatArray(9)
    private val last = FloatArray(9)
    private var saw = false

    private var nudge = 0f

    /** Before every frame of [b], in which [news] may look different. */
    internal fun follow(b: GlassBackdrop, news: RectF) {
        if (b !== behind || !v.isShown) return
        if (moved()) v.invalidate() // glass that moves (the keyboard, an animation) looks at another part of its backdrop
        else if (!news.isEmpty && RectF.intersects(news, area)) {
            // Android draws only the spot that changed again, in this layer as well, but the blur carries it further: the rest would keep
            // the old picture, with a hard edge. A layer that itself changed is drawn again whole, and nothing is turned here, so a pivot
            // is something to change that can't be seen.
            nudge = 1 - nudge
            lens.setPivotX(nudge)
            Glass.nudged++
        }
    }

    internal fun attach() {
        Glass.onScreen += v
        seek()
    }

    internal fun detach() {
        Glass.onScreen -= v
        slab.discardDisplayList()
        lens.discardDisplayList()
        behind = null
        for (x in listOf(tinting, shining, giving)) x?.end()
        if (held) { held = false; paint.lit = 0f; if (gives) { v.scaleX = 1f; v.scaleY = 1f } } // taken away under the finger
    }

    internal fun size() {
        paint.setBounds(0, trim, v.width, max(trim, v.height - trim))
        recut()
    }

    private fun recut() { effect = null; stale = true; v.invalidate() }

    /** [b] has another wall or another size. */
    internal fun again(b: GlassBackdrop) { if (b === behind) { stale = true; v.invalidate() } }

    internal fun seek() {
        val up = generateSequence(v.parent as? View) { it.parent as? View }
        // On another piece a lens would look like a hole in it: glass doesn't see other glass.
        behind = (backdrop ?: if (up.any { it is GlassPiece }) null else nearest())?.takeIf { b -> b.rootView === v.rootView && up.none { it === b } }
        inside = behind == null && up.any { it is GlassBackdrop || it is GlassPiece }
        stale = true
        float()
        v.invalidate()
    }

    /** The nearest backdrop that is drawn before this piece: an older sibling of it or of what it is in, or something in one, however
     *  deep. One that is on screen goes before one that isn't. */
    private fun nearest(): GlassBackdrop? {
        var hidden: GlassBackdrop? = null
        var at = v
        while (true) {
            val p = at.parent as? ViewGroup ?: return hidden
            for (i in p.indexOfChild(at) - 1 downTo 0) for (b in backdrops(p.getChildAt(i))) if (b.isShown) return b else hidden = hidden ?: b
            if (p is GlassBackdrop) return null // among what scrolls: glass there would have to look through itself
            at = p
        }
    }

    /** The backdrops in [s], the one that is drawn last first. What is in one of them belongs to it. */
    private fun backdrops(s: View): Sequence<GlassBackdrop> = when (s) {
        is GlassBackdrop -> sequenceOf(s)
        is ViewGroup -> (s.childCount - 1 downTo 0).asSequence().flatMap { backdrops(s.getChildAt(it)) }
        else -> emptySequence()
    }

    /** Only what floats throws a shadow. */
    private fun float() { v.elevation = (lift ?: if (behind != null && body == null) cut.lift else 0f) * dp }

    /** True when the piece sees another part of its backdrop than the last time, or sees it for the first time. */
    private fun moved(): Boolean {
        val b = behind ?: return false
        map.reset()
        v.transformMatrixToGlobal(map)
        b.transformMatrixToLocal(map)
        map.getValues(now)
        if (b.ready == saw && now.contentEquals(last)) return false
        saw = b.ready
        now.copyInto(last)
        stale = true
        return true
    }

    internal fun draw(canvas: Canvas) {
        paint.body = body ?: if (inside) quiet else if (!look(canvas)) GlassBody.SOLID else if (cut.deep) GlassBody.DEEP else GlassBody.CLEAR
        paint.draw(canvas)
    }

    /** Draws what lies behind through the lens. False where that can't be done. */
    private fun look(canvas: Canvas): Boolean {
        val b = behind ?: return false
        val tier = Glass.tier
        val w = v.width; val h = v.height - 2 * trim
        if (Build.VERSION.SDK_INT < 31 || tier == GlassTier.SOLID || !canvas.isHardwareAccelerated || w <= 0 || h <= 0) return false
        moved()
        if (!saw || !map.invert(back)) return false // turned or squashed flat
        // Two and a half deviations of real content around it, or the blur would smear its own edge.
        margin = ceil((if (tier == GlassTier.FULL) max(cut.frost, 3 * cut.clear) else cut.fog) * 2.5f * dp * q).toInt()
        val pw = ceil(w * q).toInt(); val ph = ceil(h * q).toInt()
        // Android would drop the effect without a word.
        if (pw + 2 * margin > canvas.maximumBitmapWidth || ph + 2 * margin > canvas.maximumBitmapHeight) return false
        if (effect == null || effectTier != tier) {
            // Each cut by itself: when only the settings' sheet is too much for this phone, the app still opens, and that must not count as good.
            Trial.begin(c, "${Trial.GLASS} $cut")
            effect = GlassCutter.effect(this, tier, w * q, h * q, margin.toFloat(), dp * q, !c.resources.getBoolean(R.bool.gp_light_bars))
            effectTier = tier
            stale = true
            Glass.made++
        }
        if (stale || !slab.hasDisplayList() || !lens.hasDisplayList()) film(b, w, h, pw, ph) // Android throws recordings away while the app isn't seen
        canvas.drawRenderNode(slab)
        return true
    }

    /** Records the glass: [w] by [h] pixels of the screen, [pw] by [ph] of its own. */
    private fun film(b: GlassBackdrop, w: Int, h: Int, pw: Int, ph: Int) {
        val more = margin / q
        lens.setPosition(0, 0, pw + 2 * margin, ph + 2 * margin)
        lens.setRenderEffect(effect)
        val rec = lens.beginRecording()
        try {
            rec.translate(margin.toFloat(), margin.toFloat())
            rec.scale(q, q)
            rec.translate(0f, -trim.toFloat())
            rec.concat(back)
            area.set(-more, trim - more, w + more, trim + h + more)
            map.mapRect(area)
            // Beyond the edge of the screen the wall goes on, or the glass would darken there.
            val wall = b.wall as? GlassWall
            if (wall == null) rec.drawColor(Gp.color(c, R.color.gp_lg_wall))
            else if (area.left < 0 || area.top < 0 || area.right > b.width || area.bottom > b.height) wall.beyond(rec, area)
            rec.drawRenderNode(b.node)
        } finally {
            lens.endRecording()
        }
        slab.setPosition(0, 0, pw, ph)
        slab.setPivotX(0f); slab.setPivotY(0f)
        slab.setScaleX(1 / q); slab.setScaleY(1 / q)
        slab.setTranslationY(trim.toFloat())
        val fin = slab.beginRecording()
        try {
            fin.translate(-margin.toFloat(), -margin.toFloat())
            fin.drawRenderNode(lens)
        } finally {
            slab.endRecording()
        }
        stale = false
        Glass.filmed++
    }

    // ----- Under the finger -----

    private var shining: ValueAnimator? = null
    private var giving: ObjectAnimator? = null
    private var held = false

    internal fun touch(e: MotionEvent) {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN, MotionEvent.ACTION_MOVE -> {
                if (e.actionMasked == MotionEvent.ACTION_DOWN) hold(true)
                if (held) { paint.shine(e.x, e.y); v.invalidate() }
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> hold(false)
        }
    }

    private fun hold(on: Boolean) {
        if (held == on) return
        held = on
        shining?.cancel()
        if (!Motion.on()) { paint.lit = if (on) 1f else 0f; v.invalidate(); return }
        shining = ValueAnimator.ofFloat(paint.lit, if (on) 1f else 0f).apply {
            duration = if (on) 140 else 420
            interpolator = Motion.easeOut
            addUpdateListener { paint.lit = it.animatedValue as Float; v.invalidate() }
            start()
        }
        if (!gives) return
        giving?.cancel()
        giving = Glass.give(v, on).also { it.start() }
    }
}

/** The effects themselves. On its own, because Android 11 doesn't have these classes. */
@RequiresApi(31)
private object GlassCutter {
    /**
     * For a piece of [w] by [h] in the middle of a layer that has [m] more on every side, all in pixels of that layer; [px] of them
     * make a dp. The colour comes first and the blur after it. The other way round a white card under the glass would be cut off
     * flat and get a hard edge back, and no blur can make anything brighter or darker than what goes into it.
     */
    fun effect(p: GlassPane, tier: GlassTier, w: Float, h: Float, m: Float, px: Float, night: Boolean): RenderEffect {
        val k = p.cut
        val tone = if (Build.VERSION.SDK_INT >= 33 && Glass.shaders) GlassShaders.tone(night, k.deep) else tone(p.c, night)
        if (tier != GlassTier.FULL || Build.VERSION.SDK_INT < 33) return blur(k.fog * px, tone)
        val rim = GlassShaders.bend(m, m, w, h, p.radius * px / p.dp, k.bezel * px, k.bend * px, k.split, false)
        return RenderEffect.createBlendModeEffect(blur(k.frost * px, tone), RenderEffect.createChainEffect(rim, blur(k.clear * px, tone)), BlendMode.SRC_OVER)
    }

    /** Without shaders: the colour as on the web, and then no channel gets brighter (by night) or darker (by day) than gp_lg_calm. */
    private fun tone(c: Context, night: Boolean): RenderEffect {
        val lum = if (night) GlassShaders.LUM_NIGHT else GlassShaders.LUM_DAY
        val colour = ColorMatrix().apply { setSaturation(if (night) GlassShaders.SAT_NIGHT else GlassShaders.SAT_DAY); postConcat(ColorMatrix().apply { setScale(lum, lum, lum, 1f) }) }
        val limit = BlendModeColorFilter(Gp.color(c, R.color.gp_lg_calm), if (night) BlendMode.DARKEN else BlendMode.LIGHTEN)
        return RenderEffect.createColorFilterEffect(limit, RenderEffect.createColorFilterEffect(ColorMatrixColorFilter(colour)))
    }

    /** A CSS blur() of [sigma] pixels: Android asks for a radius and makes .57735 of it plus .5 of that. */
    private fun blur(sigma: Float, input: RenderEffect): RenderEffect {
        val r = ((sigma - .5f) / .57735f).coerceAtLeast(.1f)
        return RenderEffect.createBlurEffect(r, r, input, Shader.TileMode.CLAMP)
    }
}

/** Compiled once, when the first piece of glass is drawn. An effect copies the numbers a shader has at that moment, so all pieces
 *  share one of each. */
internal object GlassShaders {
    const val SAT_NIGHT = 1.6f
    const val LUM_NIGHT = 1.08f
    const val SAT_DAY = 1.5f
    const val LUM_DAY = 1.03f

    @get:RequiresApi(33) private val bender by lazy { RuntimeShader(BEND) }
    @get:RequiresApi(33) private val toner by lazy { RuntimeShader(TONE) }
    /** Every Android has its own compiler for them. Should one not like these, there is still the frosted glass. */
    @get:RequiresApi(33) val work by lazy { runCatching { listOf(bender, toner) }.onFailure { Log.w("Glass", "No shaders on this phone", it) }.isSuccess }

    @RequiresApi(33)
    fun tone(night: Boolean, deep: Boolean): RenderEffect {
        if (night) toner.setFloatUniform("light", SAT_NIGHT, LUM_NIGHT) else toner.setFloatUniform("light", SAT_DAY, LUM_DAY)
        // Where it begins to hold back and what nothing passes, as the square of a channel, which is close to its light. Deep glass has a
        // fuller tint on top that does some of it.
        when {
            night -> toner.setFloatUniform("calm", if (deep) .042f else .02f, if (deep) .108f else .05f)
            else -> toner.setFloatUniform("calm", if (deep) .64f else .66f, if (deep) .46f else .50f)
        }
        return RenderEffect.createRuntimeShaderEffect(toner, "content")
    }

    /** The bent rim of a piece of [w] by [h] whose corner is at [x], [y]; the [whole] of it, cut to its shape, for a drop with nothing
     *  frosted underneath. */
    @RequiresApi(33)
    fun bend(x: Float, y: Float, w: Float, h: Float, radius: Float, bezel: Float, bend: Float, split: Float, whole: Boolean): RenderEffect {
        val half = min(w, h) / 2
        val reach = bezel.coerceAtMost(half).coerceAtLeast(1f)
        bender.setFloatUniform("pane", x, y, x + w, y + h)
        bender.setFloatUniform("radius", radius.coerceAtMost(half))
        bender.setFloatUniform("bezel", reach)
        bender.setFloatUniform("bend", bend.coerceAtMost(reach * 1.5f))
        bender.setFloatUniform("split", split)
        bender.setFloatUniform("whole", if (whole) 1f else 0f)
        return RenderEffect.createRuntimeShaderEffect(bender, "content")
    }

    /** The rim: looks further inwards the closer it is to the edge, red a little more than blue. It fades out towards the middle, where
     *  the frosted picture shows. */
    const val BEND = """
uniform shader content;
uniform float4 pane;
uniform float radius;
uniform float bezel;
uniform float bend;
uniform float split;
uniform float whole;

// Where a pixel is in the piece: x and y point the way out, z is how deep inside it lies.
float3 edge(float2 xy) {
    float2 p = xy - (pane.xy + pane.zw) * 0.5;
    float2 s = float2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
    float2 q = abs(p) - (pane.zw - pane.xy) * 0.5 + radius;
    if (q.x > 0.0 && q.y > 0.0) {
        float l = length(q);
        return float3(q / max(l, 0.001) * s, radius - l);
    }
    return q.x > q.y ? float3(s.x, 0.0, radius - q.x) : float3(0.0, s.y, radius - q.y);
}

half4 main(float2 xy) {
    float3 e = edge(xy);
    float t = clamp(e.z / bezel, 0.0, 1.0);
    float show = whole > 0.0 ? clamp(e.z + 0.5, 0.0, 1.0) : 1.0 - smoothstep(0.12, 0.8, t);
    if (show <= 0.0) return half4(0.0);
    float u = 1.0 - t;
    float2 off = -e.xy * bend * (0.8 * u * u + 0.2 * u * u * u * u * u);
    half4 c = content.eval(xy + off);
    if (split > 0.0) {
        c.r = content.eval(xy + off * (1.0 + split)).r;
        c.b = content.eval(xy + off * (1.0 - split)).b;
        c.a = max(c.a, max(c.r, c.b)); // between words there is nothing, and colour without a body would glare
    }
    return c * half(show);
}
"""

    /**
     * What the glass does to colour. It is livelier than what lies behind, and calm: by night nothing gets so bright, by day nothing so
     * dark, that words on the glass couldn't be read. By night the limit is above where it begins, by day below it, so the order of the
     * two says which it is.
     */
    const val TONE = """
uniform shader content;
uniform float2 light;
uniform float2 calm;

const float3 EYE = float3(0.2126, 0.7152, 0.0722);

half4 main(float2 xy) {
    float3 c = float3(content.eval(xy).rgb);
    c = clamp(mix(float3(dot(c, EYE)), c, light.x) * light.y, 0.0, 1.0);
    float y = dot(c * c, EYE);
    float k = calm.x;
    float end = calm.y;
    if (k < end) {
        if (y > k) c *= sqrt((end - (end - k) * exp((k - y) / (end - k))) / y);
    } else if (y < k) {
        float goal = end + (k - end) * exp((y - k) / (k - end));
        float m = dot(c, EYE);
        float n = y - 2.0 * m + 1.0;
        c = mix(c, float3(1.0), (sqrt((m - y) * (m - y) + n * (goal - y)) - (m - y)) / max(n, 0.0001));
    }
    return half4(half3(c), 1.0);
}
"""
}
