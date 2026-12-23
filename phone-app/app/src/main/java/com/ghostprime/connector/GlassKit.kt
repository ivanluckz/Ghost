package com.ghostprime.connector

import android.animation.AnimatorListenerAdapter
import android.animation.Animator
import android.animation.ObjectAnimator
import android.animation.StateListAnimator
import android.animation.ValueAnimator
import android.content.Context
import android.content.pm.ActivityInfo
import android.content.res.Resources
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.BitmapShader
import android.graphics.BlendMode
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.ColorFilter
import android.graphics.ColorMatrixColorFilter
import android.graphics.ComposeShader
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Outline
import android.graphics.Paint
import android.graphics.Path
import android.graphics.PixelFormat
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.RenderNode
import android.graphics.Shader
import android.graphics.SweepGradient
import android.graphics.drawable.Drawable
import android.os.Build
import android.text.TextPaint
import android.util.AttributeSet
import android.util.FloatProperty
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.AnimationUtils
import android.view.animation.Interpolator
import android.view.animation.LinearInterpolator
import android.widget.Button
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import org.xmlpull.v1.XmlPullParser
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin

// What goes with Glass.kt: glass that is only painted, the wall, tabs with a gliding drop, and how things give and swell.

/** What painted glass is made of, in the order of gpBody in attrs.xml. */
enum class GlassBody {
    /** A clear tint, over a lens. */ CLEAR,
    /** A fuller one for big pieces, over a lens. */ DEEP,
    /** Opaque: glass on a phone that can't or mustn't blur. */ SOLID,
    /** A quiet tile among what scrolls. */ TILE,
    /** The same tile, raised: the one that matters. */ HOT,
    /** Sunk in: a track, a field, a box for code. */ WELL,
    /** Nearly opaque, for windows that lie over other apps and can't see them. */ COVER,
    /** The accent itself, for the one button that matters. Its words are gp_text_on_accent. */ ACCENT,
    /** The drop of a [GlassChoice]. */ DROP,
}

/** The colours of the glass, looked up once for Night and once for Day: a chat can hold hundreds of tiles. */
private class Ink(r: Resources, t: Resources.Theme?) {
    private val c = { id: Int -> r.getColor(id, t) }
    /** Every body: its tint, then the sheen on it at the top, in the middle and at the bottom. */
    private val bodies = GlassBody.entries.map { b ->
        when (b) {
            GlassBody.CLEAR -> intArrayOf(c(R.color.gp_lg_clear), c(R.color.gp_lg_clear_top), c(R.color.gp_lg_clear_mid), c(R.color.gp_lg_clear_end))
            GlassBody.DEEP -> intArrayOf(c(R.color.gp_lg_deep), c(R.color.gp_lg_deep_top), c(R.color.gp_lg_deep_mid), c(R.color.gp_lg_deep_end))
            GlassBody.SOLID -> intArrayOf(c(R.color.gp_lg_solid), c(R.color.gp_lg_solid_top), c(R.color.gp_lg_solid_mid), c(R.color.gp_lg_solid_end))
            GlassBody.COVER -> intArrayOf(c(R.color.gp_lg_cover), c(R.color.gp_lg_deep_top), c(R.color.gp_lg_deep_mid), c(R.color.gp_lg_deep_end))
            GlassBody.TILE -> even(c(R.color.gp_lg_tile), c(R.color.gp_lg_tile_top), c(R.color.gp_lg_tile_end))
            GlassBody.HOT -> even(c(R.color.gp_lg_tile), c(R.color.gp_lg_hot_top), c(R.color.gp_lg_hot_end))
            GlassBody.DROP -> even(0, c(R.color.gp_lg_hot_top), c(R.color.gp_lg_hot_end))
            GlassBody.WELL -> intArrayOf(c(R.color.gp_lg_well), 0, 0, 0)
            GlassBody.ACCENT -> intArrayOf(0, c(R.color.gp_accent_hi), c(R.color.gp_accent_mid), c(R.color.gp_accent_2))
        }
    }
    private fun even(under: Int, top: Int, end: Int) = intArrayOf(under, top, ColorUtils.blendARGB(top, end, .5f), end)
    fun of(b: GlassBody) = bodies[b.ordinal]
    val hi = c(R.color.gp_lg_hi)
    val mid = c(R.color.gp_lg_mid)
    val lo = c(R.color.gp_lg_lo)
    val bevelTop = c(R.color.gp_lg_bevel_top)
    val bevelEnd = c(R.color.gp_lg_bevel_end)
    val bevelIn = c(R.color.gp_lg_bevel_in)
    val glow = c(R.color.gp_lg_glow)
    val line = c(R.color.gp_lg_line)
    val dent = c(R.color.gp_lg_dent)
    val dropLine = c(R.color.gp_lg_drop_line)
    val dropGlow = c(R.color.gp_lg_drop_glow)

    companion object {
        private var night: Ink? = null
        private var day: Ink? = null
        fun of(r: Resources, t: Resources.Theme?) =
            if (r.getBoolean(R.bool.gp_light_bars)) day ?: Ink(r, t).also { day = it } else night ?: Ink(r, t).also { night = it }
    }
}

/**
 * The painted part of glass: its body and the light on its rim, which follows the shape. By itself, without a lens, it is
 * the quiet glass of everything that scrolls. It works as a background in XML too, so a bg_*.xml can keep its name:
 *
 *     <drawable xmlns:app="http://schemas.android.com/apk/res-auto"
 *         class="com.ghostprime.connector.GlassDrawable" app:gpBody="tile" app:gpRadius="22dp" />
 */
class GlassDrawable() : Drawable() {
    constructor(c: Context, radius: Float, body: GlassBody) : this() {
        this.radius = radius
        this.body = body
        load(c.resources, c.theme)
    }

    /** Of the corners, in pixels. More than half the height makes a capsule. */
    var radius = 0f
        set(r) { if (r != field) { field = r; shape() } }
    var body = GlassBody.TILE
        set(b) { if (b != field) { field = b; shape() } }
    /** A state's colour, and how much of it there is, from 0 to 1. */
    var tint = 0
        private set
    var tinted = 0f
        private set

    /** The light under the finger, from 0 to 1. */
    internal var lit = 0f
        set(x) { field = x; bloom.alpha = (veil * x).roundToInt(); spark.alpha = bloom.alpha }

    private lateinit var ink: Ink
    private var day = false
    private var dp = 1f
    private var veil = 255
    private val box = RectF()
    private val stops = IntArray(3)
    private val points = Array(4) { FloatArray(POINTS) } // spots on the edge and which way is out there: x, y, nx, ny
    private val angles = FloatArray(POINTS)
    private val rims = IntArray(POINTS)
    private val insides = IntArray(POINTS)
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val rim = line()
    private val inner = line()
    private val bloom = Paint(Paint.ANTI_ALIAS_FLAG)
    private val spark = line()
    private val at = Matrix()

    private fun line() = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }

    override fun inflate(r: Resources, p: XmlPullParser, a: AttributeSet, t: Resources.Theme?) {
        super.inflate(r, p, a, t)
        val v = t?.obtainStyledAttributes(a, R.styleable.GlassDrawable, 0, 0) ?: r.obtainAttributes(a, R.styleable.GlassDrawable)
        radius = v.getDimension(R.styleable.GlassDrawable_gpRadius, 0f)
        body = GlassBody.entries[v.getInt(R.styleable.GlassDrawable_gpBody, GlassBody.TILE.ordinal)]
        if (v.hasValue(R.styleable.GlassDrawable_gpTint)) tint(v.getColor(R.styleable.GlassDrawable_gpTint, 0))
        v.recycle()
        load(r, t)
    }

    /** What a copy needs. Android keeps this for every XML file and makes each view a drawable of its own from it. Without it, all
     *  buttons of a kind on a screen would share one, and its size. */
    private class Recipe(d: GlassDrawable) : ConstantState() {
        private val radius = d.radius; private val body = d.body; private val tint = d.tint; private val tinted = d.tinted
        private val ink = d.ink; private val day = d.day; private val dp = d.dp; private val changes = d.changingConfigurations
        override fun newDrawable() = GlassDrawable().also { it.radius = radius; it.body = body; it.tint = tint; it.tinted = tinted; it.load(ink, day, dp) }
        override fun getChangingConfigurations() = changes
    }
    override fun getConstantState(): ConstantState? = if (::ink.isInitialized) Recipe(this) else null
    /** Night and Day have other colours, so what was made for one is no use for the other. */
    override fun getChangingConfigurations() = super.getChangingConfigurations() or ActivityInfo.CONFIG_UI_MODE or ActivityInfo.CONFIG_DENSITY

    private fun load(r: Resources, t: Resources.Theme?) = load(Ink.of(r, t), r.getBoolean(R.bool.gp_light_bars), r.displayMetrics.density)
    private fun load(ink: Ink, day: Boolean, dp: Float) {
        this.ink = ink; this.day = day; this.dp = dp
        bloom.shader = RadialGradient(0f, 0f, 1f, intArrayOf(ink.glow, ink.glow and 0xFFFFFF), floatArrayOf(0f, 1f), Shader.TileMode.CLAMP)
        spark.shader = RadialGradient(0f, 0f, 1f, intArrayOf(ink.hi, ink.hi and 0xFFFFFF), floatArrayOf(.1f, 1f), Shader.TileMode.CLAMP)
        shape()
    }

    /** Lays a state's colour into the glass, [amount] of it from 0 to 1. */
    fun tint(colour: Int, amount: Float = 1f) {
        tint = colour; tinted = amount
        shape()
    }

    /** Moves the light to where the finger is. */
    internal fun shine(x: Float, y: Float) {
        at.setScale(140 * dp, 140 * dp); at.postTranslate(x, y)
        bloom.shader.setLocalMatrix(at)
        at.setScale(110 * dp, 110 * dp); at.postTranslate(x, y)
        spark.shader.setLocalMatrix(at)
    }

    override fun onBoundsChange(b: Rect) = shape()

    private val floats get() = body == GlassBody.CLEAR || body == GlassBody.DEEP || body == GlassBody.SOLID || body == GlassBody.COVER
    private fun corner() = radius.coerceAtMost(min(bounds.width(), bounds.height()) / 2f)

    private fun shape() {
        invalidateSelf()
        if (bounds.isEmpty || !::ink.isInitialized) return
        colour()
        light()
    }

    /** Tint, sheen and a state's colour in one gradient, so there is only one thing to paint. */
    private fun colour() {
        val b = ink.of(body)
        // Dark enough by night and light enough by day for the words on it, whatever colour the state has.
        val state = if (day) ColorUtils.blendARGB(tint, Color.WHITE, .7f) else dim(tint, .05f)
        for (i in 0..2) {
            stops[i] = ColorUtils.compositeColors(b[i + 1], b[0])
            if (tinted > 0) stops[i] = ColorUtils.compositeColors(fade(state or (255 shl 24), tinted * STATE[i]), stops[i])
        }
        // The accent gets deep soon enough for white words in the middle of a button.
        val half = when (body) { GlassBody.ACCENT -> .36f; GlassBody.DEEP, GlassBody.COVER -> .38f; GlassBody.CLEAR, GlassBody.SOLID -> .44f; else -> .5f }
        fill.shader = LinearGradient(0f, bounds.top.toFloat(), 0f, bounds.bottom.toFloat(), stops, floatArrayOf(0f, half, 1f), Shader.TileMode.CLAMP)
    }

    /**
     * The rim catches light from the upper left and lets it out again at the lower right. How much of it a spot shows depends on
     * the way it faces and on how far it is from there, so the light runs around the real shape: one sweep around the middle, with a
     * colour for each of [POINTS] spots on the edge.
     */
    private fun light() {
        val w = bounds.width().toFloat(); val h = bounds.height().toFloat()
        trace(w, h, corner())
        val (x, y, nx, ny) = points
        val strength = when (body) { GlassBody.TILE -> .45f; GlassBody.HOT -> .7f; GlassBody.DROP -> .62f; GlassBody.ACCENT -> if (day) .5f else .8f; else -> 1f }
        val low = when (body) { GlassBody.TILE, GlassBody.HOT, GlassBody.WELL -> ink.line; GlassBody.DROP -> ink.dropLine; else -> ink.lo }
        val mid = if (tinted > 0) ColorUtils.blendARGB(ink.mid, ColorUtils.setAlphaComponent(tint, Color.alpha(ink.mid)), tinted * .6f) else ink.mid
        for (i in 0 until POINTS) {
            if (body == GlassBody.WELL) { rims[i] = low; insides[i] = fade(ink.dent, max(0f, -ny[i])); continue } // a well has a shadow there instead
            val faces = -(nx[i] * .5f + ny[i] * .866f)
            if (day && (body == GlassBody.TILE || body == GlassBody.HOT)) { // white on white: there the shade draws the edge
                rims[i] = fade(ink.lo, (if (body == GlassBody.HOT) .7f else .5f) - .4f * faces)
                insides[i] = ink.bevelTop
                continue
            }
            val far = (x[i] / w + y[i] / h) / 2
            val shine = strength * if (faces > 0) faces.pow(.9f) * (1 - .66f * ease(far / .56f)) else .72f * (-faces).pow(.9f) * (1 - .66f * ease((1 - far) / .56f))
            rims[i] = if (shine < .4f) mix(low, mid, shine / .4f) else mix(mid, ink.hi, ((shine - .4f) / .5f).coerceAtMost(1f))
            val edge = fade(if (ny[i] < 0) ink.bevelTop else ink.bevelEnd, abs(ny[i]).pow(1.5f) * strength)
            insides[i] = if (Color.alpha(edge) > Color.alpha(ink.bevelIn)) edge else ink.bevelIn
        }
        rim.shader = SweepGradient(bounds.exactCenterX(), bounds.exactCenterY(), rims, angles)
        inner.shader = SweepGradient(bounds.exactCenterX(), bounds.exactCenterY(), insides, angles)
    }

    /** Walks once around the rounded edge, clockwise from the middle of the right side. */
    private fun trace(w: Float, h: Float, r: Float) {
        val (px, py, nx, ny) = points
        var n = 0
        fun spot(x: Float, y: Float, a: Float, b: Float) {
            px[n] = x; py[n] = y; nx[n] = a; ny[n] = b
            val turn = (atan2(y - h / 2, x - w / 2) / (2 * PI)).toFloat()
            angles[n] = max(if (n == 0) 0f else angles[n - 1], if (turn < 0) turn + 1 else turn)
            n++
        }
        spot(w, h / 2, 1f, 0f)
        for (side in 0..3) {
            // A corner, then what is straight after it.
            val cx = if (side == 0 || side == 3) w - r else r
            val cy = if (side < 2) h - r else r
            for (i in 0..ARC) {
                val a = (side + i / ARC.toFloat()) * PI.toFloat() / 2
                spot(cx + r * cos(a), cy + r * sin(a), cos(a), sin(a))
            }
            if (side < 3) for (i in 1..LINE) {
                val f = i / (LINE + 1f)
                when (side) {
                    0 -> spot(w - r + (2 * r - w) * f, h, 0f, 1f)
                    1 -> spot(0f, h - r + (2 * r - h) * f, -1f, 0f)
                    else -> spot(r + (w - 2 * r) * f, 0f, 0f, -1f)
                }
            }
        }
        spot(w, h / 2, 1f, 0f)
        angles[0] = 0f; angles[n - 1] = 1f
        if (r == 0f) for (i in 1 until n - 1) angles[i] = angles[i].coerceIn(angles[i - 1], 1f)
    }

    override fun draw(canvas: Canvas) {
        if (bounds.isEmpty || !::ink.isInitialized) return
        val r = corner()
        if (body == GlassBody.DROP) glow(canvas, r)
        box.set(bounds)
        canvas.drawRoundRect(box, r, r, fill)
        if (lit > 0) canvas.drawRoundRect(box, r, r, bloom)
        // The light just inside the rim, in lines that lie over each other, so that it fades. A tile has only a lip.
        for (i in 0 until if (floats) FADE.size else 2) {
            inner.alpha = (veil * FADE[i]).roundToInt()
            stroke(canvas, r, inner, 1.2f, WIDE[i])
        }
        stroke(canvas, r, rim, 0f, if (body == GlassBody.TILE || body == GlassBody.WELL) 1f else 1.2f)
        if (lit > 0 && body != GlassBody.WELL) stroke(canvas, r, spark, 0f, 1.4f)
    }

    /** A line [wide] dp thick that begins [gap] dp inside the edge. */
    private fun stroke(canvas: Canvas, r: Float, p: Paint, gap: Float, wide: Float) {
        val i = (gap + wide / 2) * dp
        p.strokeWidth = wide * dp
        box.set(bounds); box.inset(i, i)
        if (box.width() > 0 && box.height() > 0) canvas.drawRoundRect(box, max(0f, r - i), max(0f, r - i), p)
    }

    private var glowing: Paint? = null
    private val whole = Path()

    /** The accent's light under a drop. */
    private fun glow(canvas: Canvas, r: Float) {
        val p = glowing ?: Paint(Paint.ANTI_ALIAS_FLAG).apply { setShadowLayer(7.8f * dp, 0f, 3 * dp, ink.dropGlow) }.also { glowing = it }
        box.set(bounds)
        whole.rewind(); whole.addRoundRect(box, r, r, Path.Direction.CW)
        box.inset(3 * dp, 3 * dp)
        if (box.isEmpty) return
        canvas.save()
        canvas.clipOutPath(whole)
        canvas.drawRoundRect(box, max(0f, r - 3 * dp), max(0f, r - 3 * dp), p)
        canvas.restore()
    }

    override fun getOutline(o: Outline) {
        if (bounds.isEmpty) return
        o.setRoundRect(bounds, corner())
        o.alpha = if (body == GlassBody.SOLID || body == GlassBody.COVER || body == GlassBody.ACCENT) .99f else 0f // a shadow would show through the others
    }
    override fun setAlpha(alpha: Int) { veil = alpha; fill.alpha = alpha; rim.alpha = alpha; lit = lit; invalidateSelf() }
    override fun getAlpha() = veil
    override fun setColorFilter(f: ColorFilter?) { for (p in listOf(fill, rim, inner, bloom, spark)) p.colorFilter = f; invalidateSelf() }
    @Deprecated("Deprecated in Java")
    override fun getOpacity() = PixelFormat.TRANSLUCENT

    private companion object {
        const val ARC = 7
        const val LINE = 5
        const val POINTS = 2 + 4 * (ARC + 1) + 3 * LINE
        /** How much of a state's colour there is at the top, in the middle and at the bottom. */
        val STATE = floatArrayOf(.66f, .52f, .58f)
        /** The light inside the rim: how strong each line is, and how many dp thick. */
        val FADE = floatArrayOf(.26f, .20f, .155f, .12f, .09f, .068f, .05f, .035f, .022f)
        val WIDE = floatArrayOf(.9f, 1.7f, 2.6f, 3.6f, 4.8f, 6.2f, 7.8f, 9.7f, 12f)

        fun ease(x: Float) = x.coerceIn(0f, 1f).let { it * it * (3 - 2 * it) }
        /** From one colour to another by how much light each lets through: between a dark line and a white one there is no grey. */
        fun mix(from: Int, to: Int, t: Float): Int {
            val a = Color.alpha(from) * (1 - t); val b = Color.alpha(to) * t
            return if (a + b == 0f) 0 else ColorUtils.setAlphaComponent(ColorUtils.blendARGB(from, to, b / (a + b)), (a + b).roundToInt())
        }
        fun fade(colour: Int, by: Float) = ColorUtils.setAlphaComponent(colour, (Color.alpha(colour) * by.coerceIn(0f, 1f)).roundToInt())
        /** The same colour with no more light in it than [most]. */
        fun dim(colour: Int, most: Float): Int {
            val k = most / ColorUtils.calculateLuminance(colour or (255 shl 24)).toFloat()
            if (k >= 1) return colour
            fun ch(v: Int): Int {
                val s = v / 255f
                val l = (if (s <= .04045f) s / 12.92f else ((s + .055f) / 1.055f).pow(2.4f)) * k
                return ((if (l <= .0031308f) l * 12.92f else 1.055f * l.pow(1 / 2.4f) - .055f) * 255).roundToInt()
            }
            return Color.rgb(ch(Color.red(colour)), ch(Color.green(colour)), ch(Color.blue(colour)))
        }
    }
}

// ---------- The wall ----------

/**
 * The wallpaper (.lg-wall): three blooms of colour with folds of silk in them, and calmer in the middle, where the words are.
 * It is painted once for each size, at a third of it, and from then on only stretched. The silk is a grey picture that lets a
 * run of colours through where it is light: drawable-nodpi/gp_silk.webp, half of shared/design/liquid-silk.webp. On a tall
 * screen it is laid on its side, or only one of its folds would fit.
 */
class GlassWall(private val c: Context) : Drawable() {
    private var stretched: BitmapShader? = null
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)
    private val top = Paint(Paint.FILTER_BITMAP_FLAG)
    private val end = Paint(Paint.FILTER_BITMAP_FLAG)
    private var fades = 0L

    override fun onBoundsChange(b: Rect) {
        fades = 0
        val w = (b.width() + 2) / 3; val h = (b.height() + 2) / 3
        if (w == 0 || h == 0) { stretched = null; return }
        val day = c.resources.getBoolean(R.bool.gp_light_bars)
        val art = kept?.takeIf { it.width == w && it.height == h && keptDay == day } ?: work(w, h).also { kept = it; keptDay = day; Glass.walls++ }
        stretched = BitmapShader(art, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
            setLocalMatrix(Matrix().apply { setScale(b.width() / w.toFloat(), b.height() / h.toFloat()); postTranslate(b.left.toFloat(), b.top.toFloat()) })
        }
        paint.shader = stretched
    }

    private fun work(w: Int, h: Int): Bitmap {
        val out = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val on = Canvas(out)
        val p = Paint(Paint.DITHER_FLAG) // eight bits are too few for something this soft: without it there are steps by day
        val wide = w.toFloat(); val high = h.toFloat()
        fun col(id: Int) = Gp.color(c, id)
        fun round(x: Float, y: Float, rx: Float, ry: Float, from: Int, to: Int) {
            p.shader = RadialGradient(0f, 0f, 1f, from, to, Shader.TileMode.CLAMP).apply {
                setLocalMatrix(Matrix().apply { setScale(rx * w, ry * h); postTranslate(x * w, y * h) })
            }
            on.drawRect(0f, 0f, wide, high, p)
        }
        fun bloom(x: Float, y: Float, rx: Float, ry: Float, id: Int) = col(id).let { round(x, y, rx * .74f, ry * .74f, it, it and 0xFFFFFF) }
        on.drawColor(col(R.color.gp_lg_wall))
        bloom(.04f, 0f, .46f, .60f, R.color.gp_lg_bloom_1)
        bloom(1.04f, 1.08f, .52f, .66f, R.color.gp_lg_bloom_2)
        bloom(.78f, -.06f, .28f, .36f, R.color.gp_lg_bloom_3)

        val was = on.saveLayer(0f, 0f, wide, high, null)
        // CSS linear-gradient(112deg): from corner to corner along that direction.
        val dx = sin(112 * PI / 180).toFloat(); val dy = -cos(112 * PI / 180).toFloat()
        val k = (wide * dx + high * dy) / 2
        p.shader = LinearGradient(wide / 2 - dx * k, high / 2 - dy * k, wide / 2 + dx * k, high / 2 + dy * k,
            intArrayOf(col(R.color.gp_lg_silk_1), col(R.color.gp_lg_silk_2), col(R.color.gp_lg_silk_3), col(R.color.gp_lg_silk_4)),
            floatArrayOf(0f, .34f, .66f, 1f), Shader.TileMode.CLAMP)
        on.drawRect(0f, 0f, wide, high, p)
        val silk = BitmapFactory.decodeResource(c.resources, R.drawable.gp_silk, BitmapFactory.Options().apply { inScaled = false })
        val tall = h > w
        val sw = (if (tall) silk.height else silk.width).toFloat(); val sh = (if (tall) silk.width else silk.height).toFloat()
        val zoom = max(wide / sw, high / sh) * 1.085f
        val lay = Matrix()
        if (tall) lay.setValues(floatArrayOf(0f, 1f, 0f, 1f, 0f, 0f, 0f, 0f, 1f)) // across becomes down
        lay.postScale(zoom, zoom)
        lay.postTranslate((wide - sw * zoom) / 2, (high - sh * zoom) * if (tall) .04f else .5f)
        on.drawBitmap(silk, lay, Paint(Paint.FILTER_BITMAP_FLAG or Paint.DITHER_FLAG).apply {
            blendMode = BlendMode.DST_IN
            colorFilter = ColorMatrixColorFilter(floatArrayOf(0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, 0f, .95f * .2126f, .95f * .7152f, .95f * .0722f, 0f, 0f))
        })
        on.restoreToCount(was)
        silk.recycle()
        round(.5f, .48f, .70f, .62f, col(R.color.gp_lg_veil_mid), col(R.color.gp_lg_veil_end))
        return out
    }

    override fun draw(canvas: Canvas) { if (stretched != null) canvas.drawRect(bounds, paint) }

    /** Goes on past its own edge in the same colours. */
    internal fun beyond(canvas: Canvas, area: RectF) { if (stretched != null) canvas.drawRect(area, paint) }

    /** Lies over what scrolls again at the top and the bottom of a view that is [high], so that it dissolves there. That is the same
     *  as making the content fade, and costs two rectangles instead of a layer as big as the screen. */
    internal fun over(canvas: Canvas, high: Int, up: Int, down: Int) {
        val s = stretched ?: return
        if (up <= 0 && down <= 0) return
        val key = (high.toLong() shl 40) or (up.toLong() shl 20) or down.toLong()
        if (key != fades) {
            fades = key
            fun veil(from: Float, to: Float, vararg a: Int) = ComposeShader(s, LinearGradient(0f, from, 0f, to, a, null, Shader.TileMode.CLAMP), BlendMode.DST_IN)
            // The web's mask, the other way round: .05, .34 and 1 of the content at the top, and at the bottom 1, .42 and .05. That is
            // less than on the web, because the clock and the phone's own buttons stand right on it.
            if (up > 0) top.shader = veil(0f, up.toFloat(), 0xF2 shl 24, 0xA8 shl 24, 0)
            if (down > 0) end.shader = veil((high - down).toFloat(), high.toFloat(), 0, 0x94 shl 24, 0xF2 shl 24)
        }
        if (up > 0) canvas.drawRect(bounds.left.toFloat(), 0f, bounds.right.toFloat(), up.toFloat(), top)
        if (down > 0) canvas.drawRect(bounds.left.toFloat(), (high - down).toFloat(), bounds.right.toFloat(), high.toFloat(), end)
    }

    override fun setAlpha(alpha: Int) {}
    override fun setColorFilter(f: ColorFilter?) {}
    @Deprecated("Deprecated in Java")
    override fun getOpacity() = PixelFormat.OPAQUE

    private companion object {
        /** The last one, a megabyte. Painting it takes long enough to be felt on a slow phone, and the app's screen often opens again
         *  while the service has kept the app alive. */
        var kept: Bitmap? = null
        var keptDay = false
    }
}

// ---------- Choices ----------

/**
 * Tabs or a switch between modes (.lg-seg): equal choices on one track of glass, and a drop that glides to the chosen one. Its
 * far edge leaves first, so it stretches on the way, and while it moves it bends the words it passes over.
 *
 * What is put in it, in XML or with [set], stays an ordinary button, 48dp high, that says whether it is selected. The choice
 * looks after its colour, its background and its clicks: listen with [onChoose] and nowhere else.
 */
class GlassChoice @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : GlassLayout(c, a) {
    /** Called when the user picks another one, with its place from 0. Not for [choose]. */
    var onChoose: ((Int) -> Unit)? = null
    /** The place of the chosen one, -1 for none. */
    var chosen = -1
        private set

    private val dp = resources.displayMetrics.density
    private val drop = GlassDrawable(c, 999 * dp, GlassBody.DROP)
    /** The edges of the drop. */
    internal var from = 0f
        private set
    internal var to = 0f
        private set
    private var glide: ValueAnimator? = null
    private val words = ContextCompat.getColorStateList(c, R.color.text_choice)
    private val asButton = object : AccessibilityDelegate() {
        override fun onInitializeAccessibilityNodeInfo(v: View, i: AccessibilityNodeInfo) {
            super.onInitializeAccessibilityNodeInfo(v, i)
            i.className = Button::class.java.name
        }
    }

    init {
        orientation = HORIZONTAL
        isBaselineAligned = false
        isMeasureWithLargestChildEnabled = true // equal choices when it is as wide as its words, too
        val x = c.obtainStyledAttributes(a, R.styleable.GlassPane)
        // A capsule as long as the words have one line. With two, a rounder end would cut into them.
        if (!x.hasValue(R.styleable.GlassPane_gpRadius)) glass.radius = 30 * dp
        x.recycle()
        if (paddingLeft + paddingTop + paddingRight + paddingBottom == 0) (3 * dp).toInt().let { setPadding(it, it, it, it) }
        glass.quiet = GlassBody.WELL
    }

    /** Fills it with these words, and nothing is chosen yet. */
    fun set(vararg names: String) {
        removeAllViews()
        chosen = -1
        for (n in names) addView(Gp.text(context, R.style.Ghost_Tab, n))
    }

    /** Moves the drop to choice [i] without telling [onChoose]. */
    fun choose(i: Int, animate: Boolean = true) {
        if (i == chosen) return
        val was = chosen
        chosen = i
        for (k in 0 until childCount) getChildAt(k).isSelected = k == i
        glide?.let { glide = null; it.cancel() } // forgotten first: it must not put the drop anywhere, the next one leaves from where it is
        val on = getChildAt(i)
        if (on == null || was < 0 || !animate || !Motion.on() || !isLaidOut || !isShown) { rest(); return }
        val l = from; val r = to
        val soft = Glass.soft(context)
        glide = ValueAnimator.ofFloat(0f, NEAR).apply {
            duration = NEAR.toLong()
            interpolator = LinearInterpolator()
            addUpdateListener {
                val ms = it.animatedValue as Float
                val far = soft.getInterpolation(min(1f, ms / FAR)); val near = soft.getInterpolation(ms / NEAR)
                // It swings a little past its place, but never over the rim of the track.
                from = max(paddingLeft.toFloat(), l + (on.left - l) * if (on.left < l) far else near)
                to = min((width - paddingRight).toFloat(), r + (on.right - r) * if (on.left < l) near else far)
                invalidate()
            }
            addListener(object : AnimatorListenerAdapter() {
                override fun onAnimationEnd(a: Animator) { if (glide === a) { glide = null; rest() } }
            })
            start()
        }
    }

    /** Puts the drop on the chosen one. */
    private fun rest() {
        val on = getChildAt(chosen)
        from = on?.left?.toFloat() ?: 0f
        to = on?.right?.toFloat() ?: 0f
        invalidate()
    }

    override fun onViewAdded(v: View) {
        super.onViewAdded(v)
        // As high as the highest of them, whatever size the words have.
        v.layoutParams = (v.layoutParams as LayoutParams).apply { width = 0; weight = 1f; height = LayoutParams.MATCH_PARENT }
        v.minimumHeight = (48 * dp).toInt()
        v.background = null
        v.foreground = ContextCompat.getDrawable(context, R.drawable.glass_focus)
        v.isFocusable = true
        v.isSelected = indexOfChild(v) == chosen
        v.accessibilityDelegate = asButton
        v.setOnClickListener { val i = indexOfChild(it); if (i != chosen) { choose(i); onChoose?.invoke(i) } }
        (v as? TextView)?.run {
            gravity = Gravity.CENTER
            setTextColor(words)
            val gap = (8 * dp).toInt() // the rim is no place for words
            setPadding(paddingLeft, gap, paddingRight, gap)
            size = textSize
        }
    }

    /** What the words' size is when there is room. */
    private var size = 0f
    private val ruler = TextPaint()

    /** With large letters a word may be wider than its share. Then all of them get smaller together, so that none breaks in the middle. */
    override fun onMeasure(w: Int, h: Int) {
        val all = (0 until childCount).mapNotNull { getChildAt(it) as? TextView }
        if (all.isNotEmpty() && MeasureSpec.getMode(w) != MeasureSpec.UNSPECIFIED) {
            val share = (MeasureSpec.getSize(w) - paddingLeft - paddingRight) / childCount
            val fits = all.minOf { t ->
                ruler.set(t.paint); ruler.textSize = size
                (share - t.paddingLeft - t.paddingRight - 1) / max(1f, t.text.split(' ', '\n').maxOf(ruler::measureText))
            }
            val now = size * fits.coerceIn(.5f, 1f)
            for (t in all) if (abs(t.textSize - now) > .5f) t.setTextSize(TypedValue.COMPLEX_UNIT_PX, now)
        }
        super.onMeasure(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        super.onLayout(changed, l, t, r, b)
        if (changed || glide == null) { glide?.cancel(); glide = null; rest() }
    }

    override fun onDetachedFromWindow() {
        glide?.end()
        names.discardDisplayList(); lens.discardDisplayList()
        super.onDetachedFromWindow()
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val on = getChildAt(chosen) ?: return
        val stretch = ((to - from) / max(1, on.width) - 1).coerceIn(-.2f, 1.2f)
        val thin = max(0f, stretch) * on.height * .09f // a drop that gets longer gets thinner
        val top = max(on.top, glass.trim + paddingTop) + thin; val bottom = min(on.bottom, height - glass.trim - paddingBottom) - thin
        drop.radius = max(0f, glass.radius - paddingTop) // the corners of both have the same middle
        drop.setBounds(from.roundToInt(), top.roundToInt(), to.roundToInt(), bottom.roundToInt())
        drop.draw(canvas)
    }

    // While the drop is on its way the words are recorded, drawn once around it and once more through it, bent. Less than what lies
    // behind glass: with more than a third of the rim's width letters would fold back on themselves.
    private val names = RenderNode("gpWords")
    private val lens = RenderNode("gpDrop")
    private val hole = Path()
    private val edge = RectF()

    override fun dispatchDraw(canvas: Canvas) {
        if (glide == null || Build.VERSION.SDK_INT < 33 || Glass.tier != GlassTier.FULL || !canvas.isHardwareAccelerated || drop.bounds.isEmpty) return super.dispatchDraw(canvas)
        Trial.begin(context, "${Trial.GLASS} drop")
        names.setPosition(0, 0, width, height)
        val rec = names.beginRecording(width, height)
        try { super.dispatchDraw(rec) } finally { names.endRecording() }
        edge.set(drop.bounds)
        val round = min(drop.radius, min(edge.width(), edge.height()) / 2)
        hole.rewind(); hole.addRoundRect(edge, round, round, Path.Direction.CW)
        canvas.save()
        canvas.clipOutPath(hole)
        canvas.drawRenderNode(names)
        canvas.restore()
        lens.setPosition(drop.bounds)
        lens.setRenderEffect(GlassShaders.bend(0f, 0f, edge.width(), edge.height(), round, 20 * dp, 7 * dp, .02f, true))
        val r = lens.beginRecording()
        try { r.translate(-edge.left, -edge.top); r.drawRenderNode(names) } finally { lens.endRecording() }
        canvas.drawRenderNode(lens)
    }

    private companion object {
        /** Milliseconds until the edge that leads arrives, and the one that follows. */
        const val FAR = 380f
        const val NEAR = 520f
    }
}

// ---------- Giving and swelling ----------

private var springs: Pair<Interpolator, Interpolator>? = null
private fun springs(c: Context) = springs ?: (AnimationUtils.loadInterpolator(c, R.interpolator.gp_spring) to AnimationUtils.loadInterpolator(c, R.interpolator.gp_spring_soft)).also { springs = it }

/** --lg-spring: quick, with one visible overshoot, for small things that were let go. */
fun Glass.spring(c: Context): Interpolator = springs(c).first
/** --lg-spring-soft: for big pieces and for what glides. */
fun Glass.soft(c: Context): Interpolator = springs(c).second

/** How far a view has given: 0 at rest, 1 pressed, and past both while it springs. Every view gives by the same few pixels, so
 *  a long bar gives less than a small button. With animations off nothing gives at all. */
private object Give : FloatProperty<View>("give") {
    private fun share(v: View) = min(.1f, 3.4f * v.resources.displayMetrics.density / max(1, v.width))
    override fun setValue(v: View, x: Float) { (if (Motion.on()) 1 - x * share(v) else 1f).let { v.scaleX = it; v.scaleY = it } }
    override fun get(v: View) = (1 - v.scaleX) / share(v)
}

/** One half of it: down in 140 ms, or back in 620 ms with a spring. */
internal fun Glass.give(v: View, down: Boolean): ObjectAnimator = ObjectAnimator.ofFloat(v, Give, if (down) 1f else 0f).apply {
    duration = if (down) 140 else 620
    interpolator = if (down) Motion.easeOut else spring(v.context)
}

/** [v] gives under the finger and springs back when it is let go (.lg-press): for buttons, chips and cards that can be tapped. A piece of
 *  glass that holds buttons has glass.gives for that. */
fun Glass.give(v: View) {
    v.stateListAnimator = StateListAnimator().apply {
        addState(intArrayOf(android.R.attr.state_pressed, android.R.attr.state_enabled), give(v, true))
        addState(intArrayOf(), give(v, false))
    }
}

/** Menus, sheets and cards swell out of the spot that opened them and shrink back into it (.lg-pop). [x] and [y] say where in
 *  the view that spot is: 0 is its left or its top, 1 its right or its bottom. */
fun Glass.swell(v: View, show: Boolean, x: Float = .5f, y: Float = 0f) {
    val a = v.animate()
    a.cancel()
    if (!Motion.on()) {
        v.alpha = 1f; v.scaleX = 1f; v.scaleY = 1f
        v.visibility = if (show) View.VISIBLE else View.GONE
        return
    }
    if (!show && v.visibility != View.VISIBLE) return
    if (v.visibility != View.VISIBLE) { v.visibility = View.VISIBLE; v.alpha = 0f; v.scaleX = .86f; v.scaleY = .86f }
    // On every step, because what was hidden until now gets its size after the first one.
    a.setUpdateListener { v.pivotX = v.width * x; v.pivotY = v.height * y }
    a.setStartDelay(0)
    if (show) a.alpha(1f).scaleX(1f).scaleY(1f).setDuration(420).setInterpolator(soft(v.context)).withEndAction { a.setUpdateListener(null) }
    else a.alpha(0f).scaleX(.9f).scaleY(.9f).setDuration(180).setInterpolator(Motion.easeOut).withEndAction {
        a.setUpdateListener(null)
        v.visibility = View.GONE; v.alpha = 1f; v.scaleX = 1f; v.scaleY = 1f
    }
    a.start()
}
