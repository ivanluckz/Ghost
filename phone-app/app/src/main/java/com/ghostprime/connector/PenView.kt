package com.ghostprime.connector

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Insets
import android.graphics.Paint
import android.graphics.Path
import android.graphics.RadialGradient
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Shader
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import androidx.core.graphics.ColorUtils

/** Your own pen over any app: draw, then "Ask" about it, or just leave it there to show someone. */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
class PenView(c: Context, private val onDone: (PenView) -> Unit, private val onClose: () -> Unit) : FrameLayout(c) {
    private val strokes = ArrayList<Pair<Path, Int>>()
    private var drawing = false // the last one still grows
    private var ink = Mark.COLORS.getValue("red")
    private var lx = 0f; private var ly = 0f
    private val liner = Liner(c)
    private fun px(v: Int) = Gp.px(context, v)

    /** The finished lines. The graphics chip keeps them as a picture, so the next line goes as fast after a hundred of them as after none. */
    private val sheet = object : View(c) { override fun onDraw(c: Canvas) { for (i in 0 until strokes.size - (if (drawing) 1 else 0)) line(c, i) } }.apply { setLayerType(LAYER_TYPE_HARDWARE, null) }
    /** The one under your finger. */
    private val tip = object : View(c) { override fun onDraw(c: Canvas) { if (drawing) line(c, strokes.size - 1) } }
    private fun line(c: Canvas, i: Int) = strokes[i].let { (path, colour) -> liner.draw(c, path, colour) }

    private val tools = Cover(c, Gp.dp(c, 99f)).apply { gravity = Gravity.CENTER_VERTICAL; clipChildren = false; clipToPadding = false; px(5).let { setPadding(it, it, it, it) } } // the ring may be wider than its bead's place
    private val beads = Mark.COLORS.map { (name, colour) -> Bead(c, colour).apply { contentDescription = "$name pen"; setOnClickListener { ink = colour; choose() } } }
    private val undo = tool(R.drawable.ic_fl_undo, "Undo") { strokes.removeLastOrNull(); drawn() }
    private val close = tool(R.drawable.ic_close, "Close") { onClose() }
    private val ask = Button(c, null, 0, R.style.Ghost_Button_Primary).apply {
        text = "Ask"
        setBackgroundResource(R.drawable.glass_primary)
        minWidth = 0; minimumWidth = 0; maxLines = 1
        Glass.give(this)
        setOnClickListener { onDone(this@PenView) }
    }

    init {
        setBackgroundColor(0x14000000) // a hint that the pen is on
        addView(sheet, LayoutParams(-1, -1))
        addView(tip, LayoutParams(-1, -1))
        for (b in beads) tools.addView(b, LinearLayout.LayoutParams(px(40), px(48)))
        for (b in listOf(undo, close)) tools.addView(b, LinearLayout.LayoutParams(px(46), px(48)))
        tools.addView(ask, LinearLayout.LayoutParams(-2, px(48)).apply { marginStart = px(4) })
        addView(tools, LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL))
        choose(); drawn()
    }

    private fun tool(icon: Int, what: String, run: () -> Unit) = ImageButton(context).apply {
        setImageResource(icon)
        setBackgroundResource(R.drawable.fl_touch)
        imageTintList = ColorStateList(arrayOf(intArrayOf(-android.R.attr.state_enabled), intArrayOf()), Gp.color(context, R.color.gp_text_2).let { intArrayOf(ColorUtils.setAlphaComponent(it, 90), it) })
        scaleType = ImageView.ScaleType.FIT_CENTER
        setPadding(px(12), px(13), px(12), px(13))
        contentDescription = what
        setOnClickListener { run() }
    }

    override fun onSizeChanged(w: Int, h: Int, ow: Int, oh: Int) {
        super.onSizeChanged(w, h, ow, oh)
        post { room() } // no new layout in the middle of one
    }

    /** Clear of a camera in the screen, and the inks as far apart as the screen lets them be. The window ends at the Back / Home buttons. */
    private fun room() {
        val all = context.getSystemService(WindowManager::class.java).currentWindowMetrics.windowInsets
        val bars = WindowInsets.Type.navigationBars()
        val i = Insets.subtract(all.getInsetsIgnoringVisibility(bars or WindowInsets.Type.displayCutout()), all.getInsetsIgnoringVisibility(bars))
        val room = width - i.left - i.right - px(20 + 10 + 4) - ask.paint.measureText(ask.text.toString()).toInt()
        var tool = px(46); var side = px(18)
        if (room - 2 * (tool + side) < beads.size * px(30)) { tool = px(40); side = px(12) } // a narrow phone, or big letters: all of it moves closer together
        for (b in beads) b.layoutParams = b.layoutParams.apply { width = ((room - 2 * (tool + side)) / beads.size).coerceIn(px(26), px(48)) }
        for (b in listOf(undo, close)) b.layoutParams = b.layoutParams.apply { width = tool }
        ask.setPadding(side, 0, side, 0)
        tools.layoutParams = (tools.layoutParams as LayoutParams).apply { setMargins(i.left, 0, i.right, i.bottom + px(14)) }
    }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); Motion.enter(tools) }

    private fun choose() { for (b in beads) b.isSelected = b.colour == ink }

    /** The finished lines are others than before. */
    private fun drawn() { undo.isEnabled = strokes.isNotEmpty(); sheet.invalidate(); tip.invalidate() }

    fun hideTools() { tools.visibility = GONE; setBackgroundColor(0) }

    /** What the drawing covers, in screen pixels; null when nothing was drawn. */
    fun area(): Rect? {
        if (strokes.isEmpty()) return null
        val all = RectF(); val b = RectF()
        for ((p, _) in strokes) { p.computeBounds(b, true); if (all.isEmpty) all.set(b) else all.union(b) }
        val at = IntArray(2).also { getLocationOnScreen(it) }
        return Rect(all.left.toInt() + at[0] - 20, all.top.toInt() + at[1] - 20, all.right.toInt() + at[0] + 20, all.bottom.toInt() + at[1] + 20)
    }

    override fun onTouchEvent(e: MotionEvent): Boolean {
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                requestUnbufferedDispatch(e) // each point as it comes, not once per frame
                strokes += Path().apply { moveTo(e.x, e.y); lineTo(e.x + .1f, e.y) } to ink; lx = e.x; ly = e.y
                drawing = true
                fade(.3f)
            }
            MotionEvent.ACTION_MOVE -> if (drawing) strokes.lastOrNull()?.first?.let { p ->
                for (i in 0 until e.historySize) curve(p, e.getHistoricalX(i), e.getHistoricalY(i))
                curve(p, e.x, e.y)
                tip.invalidate()
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> if (drawing) { strokes.lastOrNull()?.first?.lineTo(lx, ly); drawing = false; drawn(); fade(1f) }
        }
        if (e.actionMasked == MotionEvent.ACTION_DOWN) tip.invalidate()
        return true
    }

    /** While you draw, the tools let through what is under them. */
    private fun fade(to: Float) { if (Motion.on()) tools.animate().alpha(to).setStartDelay(0).setDuration(160).start() else tools.alpha = to }

    private fun curve(p: Path, x: Float, y: Float) { p.quadTo(lx, ly, (lx + x) / 2, (ly + y) / 2); lx = x; ly = y }
}

/** A drop of ink. The one you draw with is bigger and has a ring. */
@SuppressLint("ViewConstructor")
private class Bead(c: Context, val colour: Int) : View(c) {
    private val dp = Gp.dp(c, 1f)
    private val body = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        shader = RadialGradient(-.35f, -.45f, 1.5f, intArrayOf(ColorUtils.blendARGB(colour, Color.WHITE, .45f), colour, ColorUtils.blendARGB(colour, Color.BLACK, .42f)), floatArrayOf(0f, .45f, 1f), Shader.TileMode.CLAMP)
    }
    private val edge = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; color = 0x55000000 } // the white one shows on light glass too
    private val shine = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.WHITE; alpha = 170 }
    private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; color = Gp.color(c, R.color.gp_text_1) }
    private var size = 0f // 0 to 1: chosen

    init { isClickable = true; isFocusable = true; Glass.give(this) }

    override fun setSelected(on: Boolean) {
        if (on == isSelected) return
        super.setSelected(on)
        if (!isShown || !Motion.on()) { size = if (on) 1f else 0f; invalidate(); return }
        android.animation.ValueAnimator.ofFloat(size, if (on) 1f else 0f).apply {
            duration = 260; interpolator = Glass.spring(context)
            addUpdateListener { size = it.animatedValue as Float; invalidate() }
            start()
        }
    }

    override fun onDraw(c: Canvas) {
        c.translate(width / 2f, height / 2f)
        val r = (9.5f + 1.5f * size) * dp
        c.save(); c.scale(r, r); c.drawCircle(0f, 0f, 1f, body); c.restore()
        edge.strokeWidth = dp; c.drawCircle(0f, 0f, r - dp / 2, edge)
        c.save(); c.rotate(-34f, 0f, 0f); c.drawOval(-r * .42f, -r * .76f, r * .42f, -r * .4f, shine); c.restore()
        if (size > .02f) { ring.strokeWidth = 2 * dp; ring.alpha = (255 * size.coerceAtMost(1f)).toInt(); c.drawCircle(0f, 0f, r + 4.5f * dp, ring) }
    }
}
