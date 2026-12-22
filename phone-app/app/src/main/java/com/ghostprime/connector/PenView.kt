package com.ghostprime.connector

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Rect
import android.graphics.RectF
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.content.ContextCompat

/** Your own pen over any app: draw, then "Ask" about it, or just leave it there to show someone. */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
class PenView(c: Context, private val onDone: (PenView) -> Unit, private val onClose: () -> Unit) : FrameLayout(c) {
    private val strokes = ArrayList<Pair<Path, Int>>()
    private var ink = Mark.COLORS.getValue("red")
    private var lx = 0f; private var ly = 0f
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val tools = LinearLayout(c).apply {
        orientation = LinearLayout.HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        background = ContextCompat.getDrawable(c, R.drawable.bg_composer)
        val p = Gp.px(c, 8); setPadding(p, p, p, p)
    }

    init {
        setWillNotDraw(false)
        setBackgroundColor(0x14000000) // a hint that the pen is on
        for ((name, v) in Mark.COLORS) {
            val dot = View(c).apply {
                background = android.graphics.drawable.GradientDrawable().apply {
                    shape = android.graphics.drawable.GradientDrawable.OVAL
                    setColor(v)
                    setStroke(Gp.px(c, 1), 0x55000000) // the white one shows on the light bar too
                }
                contentDescription = "$name pen"
                setOnClickListener { ink = v; mark() }
                tag = v
            }
            tools.addView(dot, LinearLayout.LayoutParams(Gp.px(c, 26), Gp.px(c, 26)).apply { marginStart = Gp.px(c, 5); marginEnd = Gp.px(c, 5) })
        }
        fun button(t: String, style: Int, run: () -> Unit) = tools.addView(Button(c, null, 0, style).apply {
            text = t; textSize = 13f; minWidth = 0; minimumWidth = 0; val p = Gp.px(c, 12); setPadding(p, 0, p, 0); setOnClickListener { run() }
        }, LinearLayout.LayoutParams(-2, Gp.px(c, 42)).apply { marginStart = Gp.px(c, 5) })
        button("Undo", R.style.Ghost_Button) { strokes.removeLastOrNull(); invalidate() }
        button("Close", R.style.Ghost_Button) { onClose() }
        button("Ask", R.style.Ghost_Button_Primary) { onDone(this) }
        addView(tools, LayoutParams(-2, -2, Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL).apply { bottomMargin = Gp.px(c, 64) })
        mark()
    }

    private fun mark() { for (i in 0 until tools.childCount) tools.getChildAt(i).let { v -> if (v.tag != null) { val k = if (v.tag == ink) 1.25f else .85f; v.scaleX = k; v.scaleY = k } } }

    fun hideTools() { tools.visibility = GONE; setBackgroundColor(0); invalidate() }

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
            MotionEvent.ACTION_DOWN -> { strokes += Path().apply { moveTo(e.x, e.y); lineTo(e.x + .1f, e.y) } to ink; lx = e.x; ly = e.y }
            MotionEvent.ACTION_MOVE -> strokes.lastOrNull()?.first?.let { p ->
                for (i in 0 until e.historySize) curve(p, e.getHistoricalX(i), e.getHistoricalY(i))
                curve(p, e.x, e.y)
            }
        }
        invalidate()
        return true
    }

    private fun curve(p: Path, x: Float, y: Float) { p.quadTo(lx, ly, (lx + x) / 2, (ly + y) / 2); lx = x; ly = y }

    override fun onDraw(c: Canvas) {
        for ((p, col) in strokes) {
            paint.color = 0x66000000; paint.strokeWidth = Gp.dp(context, 8f); c.drawPath(p, paint)
            paint.color = col; paint.strokeWidth = Gp.dp(context, 5f); c.drawPath(p, paint)
        }
    }
}
