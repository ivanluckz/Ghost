package com.ghostprime.connector

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.app.Activity
import android.content.Context
import android.graphics.Rect
import android.util.AttributeSet
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityManager
import android.widget.EditText
import android.widget.ScrollView
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsAnimationCompat
import androidx.core.view.WindowInsetsAnimationCompat.BoundsCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsCompat.Type
import androidx.core.view.children
import androidx.core.view.marginEnd
import kotlin.math.max
import kotlin.math.min

// The app's one window. At the back a page that scrolls, in a backdrop (Glass.kt), and glass floating over it:
//
//   Stage   gives everything its place, clear of the bars, of a camera cutout and of the keyboard
//   Head    the name, two buttons and the tabs. Two rows on a phone held upright, one where it is wide
//   Pane    what floats over one page: pieces that hang at the top, pieces that stand at the bottom, and a sheet
//   Foot    a slim piece and the composer: one above the other, or side by side where it is wide
//   Stack   cards that stand on the composer, and scroll when there are too many
//   Question  what one of them asks, and the buttons to answer it
//   Page    what scrolls. It is told how much of it is covered, so its first and its last line can always be scrolled clear

private fun exactly(px: Int) = View.MeasureSpec.makeMeasureSpec(max(0, px), View.MeasureSpec.EXACTLY)
private fun most(px: Int) = View.MeasureSpec.makeMeasureSpec(max(0, px), View.MeasureSpec.AT_MOST)
private val free = View.MeasureSpec.makeMeasureSpec(0, View.MeasureSpec.UNSPECIFIED)
/** From here on there is room for things beside each other: a phone on its side, a tablet. */
private const val WIDE = 600
private const val GAP = 8

/**
 * Turning the phone doesn't make the screen new (configChanges in the manifest), so everything that depends on the size of the
 * window is worked out here, whenever it is measured.
 */
class Stage @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : ViewGroup(c, a) {
    private fun px(v: Int) = Gp.px(context, v)
    private val gap = px(GAP)

    private lateinit var backdrop: GlassBackdrop
    private lateinit var head: Head
    private val pages = ArrayList<Pair<Page, Pane?>>()
    private var page: Page? = null
    private val pane get() = pages.firstOrNull { it.first === page }?.second

    private var bars = Insets.NONE
    private var keyboard = 0

    init { clipChildren = false } // or the shadows of the glass end where the pieces do

    override fun onFinishInflate() {
        super.onFinishInflate()
        backdrop = findViewById(R.id.backdrop)
        head = findViewById(R.id.head)
    }

    /** Lets the window reach behind the see-through system bars (Android 15 and later insist on it). The glass and what is written on
     *  the pages stay clear of them, and of the keyboard. */
    fun edgeToEdge(act: Activity) {
        WindowCompat.enableEdgeToEdge(act.window)
        ViewCompat.setOnApplyWindowInsetsListener(this) { _, all ->
            bars = all.getInsets(Type.systemBars() or Type.displayCutout())
            keyboard = all.getInsets(Type.ime()).bottom
            requestLayout()
            WindowInsetsCompat.CONSUMED
        }
        ViewCompat.setWindowInsetsAnimationCallback(this, Slide())
    }

    // ---------- Pages ----------

    /** One page for each tab, in their order, and what floats over it. */
    fun add(p: Page, over: Pane?) {
        pages += p to over
        p.setOnScrollChangeListener { _, _, y, _, was -> if (p === page) scrolled(p, y, was) }
        p.visibility = GONE
        over?.visibility = GONE
    }

    /** Turns to [next]. It comes in from the side its tab is on. */
    fun show(next: Page, animate: Boolean = true) {
        if (next === page) return
        val was = pages.indexOfFirst { it.first === page }
        val now = pages.indexOfFirst { it.first === next }
        val hadPane = pane != null
        page = next
        for ((p, over) in pages) {
            p.animate().cancel()
            p.alpha = 1f; p.translationX = 0f
            p.visibility = if (p === next) VISIBLE else GONE
            over?.visibility = if (p === next) VISIBLE else GONE
        }
        below = 0; asideByHand = false
        requestLayout()
        if (!animate || was < 0 || !Motion.on()) return
        next.alpha = 0f
        next.translationX = px(if (now > was) 28 else -28).toFloat()
        next.animate().alpha(1f).translationX(0f).setDuration(320).setInterpolator(Glass.soft(context)).start()
        if (!hadPane) pane?.down?.run { // two composers just change places
            translationY = px(64).toFloat()
            animate().translationY(0f).setUpdateListener { veil() }.setDuration(420).setInterpolator(Glass.soft(context)).start()
        }
    }

    // ---------- Places ----------

    /** Between the bars and the keyboard there is so little left that only the composer may stay. */
    private var tight = false
    /** What floats takes so much of a small screen that the head makes room while you read. */
    private var greedy = false
    /** A card asks for a yes, and there isn't room for all of it. So the head and what hangs below it leave at once: nobody should see the
     *  button and not what it is for. */
    private var crowded = false

    override fun onMeasure(ws: Int, hs: Int) {
        val w = MeasureSpec.getSize(ws); val h = MeasureSpec.getSize(hs)
        val side = px(14)
        val low = max(bars.bottom, keyboard) + gap
        val room = h - bars.top - max(bars.bottom, keyboard)
        tight = keyboard > 0 && room < px(420)
        val small = h - bars.top - bars.bottom < px(560) * resources.configuration.fontScale
        head.measure(exactly(w - bars.left - bars.right - 2 * side), most(h))
        val under = bars.top + px(6) + head.measuredHeight + gap
        val top = if (tight) bars.top + gap else under
        val gutter = max(px(16), (w - bars.left - bars.right - px(680)) / 2) // long lines are hard to read
        for ((p, over) in pages) {
            over?.run {
                this.small = small
                foot?.alone = tight || urgent && w < px(WIDE)
                typed = max(0, keyboard - bars.bottom)
                from = top
                setPadding(bars.left + side, under, bars.right + side, low)
                measure(exactly(w), exactly(h))
            }
            p.cover(bars.left + gutter, top + (over?.upper ?: 0) + px(4), bars.right + gutter, low + (over?.lower ?: 0) + px(8), !sliding)
        }
        backdrop.measure(exactly(w), exactly(h))
        val had = crowded
        crowded = page?.let { p -> pane?.asks?.run { measuredHeight > h - p.paddingTop - p.paddingBottom } } ?: false
        if (crowded != had) { asideByHand = crowded; below = 0 } // from then on it is up to the finger
        greedy = crowded || !tight && head.measuredHeight + (pane?.run { upper + lower } ?: 0) > room * .4f
        page?.run { spare = if (crowded && !feels) paddingTop - bars.top - gap else 0 }
        setMeasuredDimension(w, h)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        backdrop.layout(0, 0, r - l, b - t)
        for ((_, over) in pages) over?.layout(0, 0, r - l, b - t)
        val x = bars.left + px(14); val y = bars.top + px(6)
        head.layout(x, y, x + head.measuredWidth, y + head.measuredHeight)
        settle()
        veil()
    }

    /** What scrolls dissolves under what floats, and is all there from 12dp beside it. */
    private fun veil() {
        if (!::head.isInitialized || height == 0) return
        val over = pane
        val top = bars.top + ((1 - aside) * (px(6) + head.height)).toInt() + ((over?.upper ?: 0) * if (whole) 1 - aside else 1f).toInt()
        val end = if (over != null && over.lower > 0) height - over.paddingBottom - over.lower + over.down.translationY.toInt() + gap + (over.foot?.saved ?: 0) else height - bars.bottom
        backdrop.fade(max(0, top) + px(12), max(0, height - end) + px(12))
    }

    /** From top to bottom, for whoever has the screen read to them. It is drawn in another order. */
    override fun addChildrenForAccessibility(out: ArrayList<View>) {
        if (!::head.isInitialized) return super.addChildrenForAccessibility(out)
        for (v in listOfNotNull(head, pane?.up, pane?.sheet, page, pane?.down)) {
            if (v.visibility != VISIBLE) continue
            if (v.isImportantForAccessibility) out += v else (v as? ViewGroup)?.addChildrenForAccessibility(out)
        }
    }

    // ---------- The head steps aside ----------

    /** How far it has: 0 it is there, 1 it is gone. */
    private var aside = 0f
    private var stepping: ValueAnimator? = null
    private var goal = 0f
    private var asideByHand = false
    /** What hangs below the head goes with it, out of the window. Otherwise it only moves up into its place. */
    private var whole = false
    /** How far the page went the same way since the finger turned round. */
    private var below = 0
    /** Someone who can't see the screen finds the tabs by feeling for them, so they stay where they are. */
    private val feels get() = context.getSystemService(AccessibilityManager::class.java).isTouchExplorationEnabled

    /** On a small screen it leaves when you scroll on, and a little way back brings it again, like a browser's address bar. */
    private fun scrolled(p: Page, y: Int, was: Int) {
        if (!greedy || !p.byHand) return
        val d = y - was
        below = if (d > 0 == below > 0) below + d else d
        val now = when { y < head.height / 2 -> false; below > px(24) -> true; below < -px(12) -> false; else -> asideByHand }
        if (now != asideByHand) { asideByHand = now; settle() }
    }

    private fun settle() {
        val to = if (tight || greedy && asideByHand && !feels) 1f else 0f
        if (to == goal) return step(aside)
        goal = to
        stepping?.cancel()
        stepping = null
        if (!isShown || !Motion.on()) return step(to)
        stepping = ValueAnimator.ofFloat(aside, to).apply {
            duration = if (to == 1f) 220 else 420
            interpolator = if (to == 1f) Motion.easeOut else Glass.soft(context)
            addUpdateListener { step(it.animatedValue as Float); veil() }
            start()
        }
    }

    private fun step(k: Float) {
        aside = k
        whole = crowded || whole && k > 0f // until it is back
        head.translationY = -k * (head.top + head.height + gap)
        head.visibility = if (k >= 1f) INVISIBLE else VISIBLE
        for ((_, over) in pages) {
            over?.up?.run {
                translationY = -k * (head.height + gap + if (whole) head.top + height + gap else 0)
                visibility = if (whole && k >= 1f) INVISIBLE else VISIBLE
            }
            if (!tight) over?.foot?.leave(k) // the slim piece at the bottom sinks behind the composer
        }
    }

    override fun onDetachedFromWindow() {
        stepping?.end()
        super.onDetachedFromWindow()
    }

    // ---------- The keyboard ----------

    private var sliding = false

    /** Android first says where everything will be when the keyboard has arrived, and then lets it slide there. The composer and the
     *  page are laid out for that end, start from where they were, and go along with it. */
    private inner class Slide : WindowInsetsAnimationCompat.Callback(DISPATCH_MODE_STOP) {
        /** What goes along, and how far from its place each is. */
        private val away = HashMap<View, Float>()

        /** The composer's lower edge, and where the text of what scrolls begins. */
        private fun at(v: View) = v.translationY + ((v.parent as? Page)?.let { v.top - it.scrollY } ?: v.bottom)
        private fun move(k: Float) {
            for ((v, by) in away) v.translationY = by * k
            veil()
        }

        override fun onPrepare(a: WindowInsetsAnimationCompat) {
            if (a.typeMask and Type.ime() == 0) return
            sliding = true
            away.clear()
            for (v in listOfNotNull(pane?.down, page?.body, pane?.form?.body)) away[v] = at(v)
        }

        override fun onStart(a: WindowInsetsAnimationCompat, b: BoundsCompat): BoundsCompat {
            if (a.typeMask and Type.ime() != 0) {
                for (v in away.keys) {
                    if (v.parent is Page) v.animate().cancel()
                    v.translationY = 0f
                    away[v] = away.getValue(v) - at(v)
                }
                move(1f)
            }
            return b
        }

        override fun onProgress(all: WindowInsetsCompat, running: List<WindowInsetsAnimationCompat>): WindowInsetsCompat {
            running.firstOrNull { it.typeMask and Type.ime() != 0 }?.let { move(1 - it.interpolatedFraction) }
            return all
        }

        override fun onEnd(a: WindowInsetsAnimationCompat) {
            if (a.typeMask and Type.ime() == 0) return
            move(0f)
            sliding = false
        }
    }
}

/** The name on the left, buttons on the right, and three tabs: below them, or between them where it is wide. */
class Head @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : ViewGroup(c, a) {
    private val gap = Gp.px(c, GAP)
    private val name get() = getChildAt(0)
    private val tools get() = getChildAt(1)
    private val tabs get() = getChildAt(2)
    private val wide get() = measuredWidth >= Gp.px(context, WIDE)

    init { clipChildren = false }

    override fun onMeasure(ws: Int, hs: Int) {
        val w = MeasureSpec.getSize(ws)
        setMeasuredDimension(w, 0)
        if (tools.visibility != GONE) tools.measure(free, free)
        val beside = if (tools.visibility != GONE) tools.measuredWidth + gap else 0
        tabs.measure(exactly(if (wide) min(w * 45 / 100, Gp.px(context, 440)) else w), free)
        val room = if (wide) w - tabs.measuredWidth - gap - beside else w - beside
        // With large letters on a small phone the ghost makes way for its name.
        val mark = findViewById<View>(R.id.headMark)
        val word = findViewById<View>(R.id.headName)
        word.measure(free, free)
        mark.visibility = if (word.measuredWidth + name.paddingLeft + name.paddingRight + mark.layoutParams.width + mark.marginEnd > room) GONE else VISIBLE
        name.measure(most(room), free)
        val row = max(name.measuredHeight, if (beside > 0) tools.measuredHeight else 0)
        setMeasuredDimension(w, if (wide) max(row, tabs.measuredHeight) else row + gap + tabs.measuredHeight)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val w = r - l
        val row = if (wide) b - t else b - t - gap - tabs.measuredHeight
        fun put(v: View, x: Int, y: Int) {
            if (v.visibility == GONE) return
            val at = if (layoutDirection == LAYOUT_DIRECTION_RTL) w - x - v.measuredWidth else x
            v.layout(at, y, at + v.measuredWidth, y + v.measuredHeight)
        }
        put(name, 0, (row - name.measuredHeight) / 2)
        put(tools, w - tools.measuredWidth, (row - tools.measuredHeight) / 2)
        // In the middle, as long as the name leaves room for that.
        put(tabs, if (wide) max((w - tabs.measuredWidth) / 2, name.measuredWidth + gap) else 0, if (wide) (row - tabs.measuredHeight) / 2 else row + gap)
    }
}

/** Its children in this order: what hangs at the top, what stands at the bottom, and perhaps a sheet that takes the room of both. */
class Pane @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : ViewGroup(c, a) {
    private val gap = Gp.px(c, GAP)
    val up: View get() = getChildAt(0)
    val down: View get() = getChildAt(1)
    val sheet: View? get() = getChildAt(2)
    /** What scrolls in the sheet. */
    val form: Page? get() = (sheet as? ViewGroup)?.getChildAt(0) as? Page
    val foot: Foot? get() = (getChildAt(1) as? ViewGroup)?.children?.firstNotNullOfOrNull { it as? Foot }

    /** What hangs at the top is drawing back: the page follows at once, and doesn't wait until it is gone. */
    var leaving = false
        set(x) { if (x != field) { field = x; requestLayout() } }

    /** How far they reach in from the head and from the lower edge. */
    val upper get() = if (up.measuredHeight > 0 && !leaving) up.measuredHeight + gap else 0
    val lower get() = if (down.visibility != GONE && down.measuredHeight > 0) down.measuredHeight + gap else 0

    /** A card on the page that waits for an answer. */
    var asks: View? = null
        set(v) { if (v !== field) { field = v; requestLayout() } }

    /** A card at the bottom waits for one. */
    var asking = false
        set(v) { if (v != field) { field = v; requestLayout() } }
    /** Set by the stage: it is low, or has large letters. */
    var small = false
    /** Then the card comes before everything but the composer: the slim piece makes way for it, and what hangs at the top should. */
    val urgent get() = asking && small

    /** How much further up the keyboard reaches than the bar it covers. A sheet doesn't get smaller for it: glass that changes its size is
     *  much work, so it goes on behind the keyboard, and what scrolls in it can be scrolled clear. */
    var typed = 0
    /** Where a sheet begins: below the head, or in its place when that has stepped aside for the keyboard. */
    var from = 0

    init { clipChildren = false; clipToPadding = false }

    override fun onMeasure(ws: Int, hs: Int) {
        val w = MeasureSpec.getSize(ws); val h = MeasureSpec.getSize(hs)
        setMeasuredDimension(w, h)
        if (childCount < 2) return
        val inner = w - paddingLeft - paddingRight
        val room = h - from - paddingBottom
        up.measure(exactly(min(inner, Gp.px(context, 560))), most(room))
        // Some of the page can always be seen, however much the laptop asks at once. But never without the whole composer.
        if (down.visibility != GONE) down.measure(exactly(inner), most(max(room - upper - if (urgent) 0 else Gp.px(context, 48), Gp.px(context, 62))))
        sheet?.run {
            if (visibility == GONE) return@run
            val wide = exactly(min(inner, Gp.px(context, 560)))
            val free = h - this@Pane.paddingBottom - from - upper
            measure(wide, most(free + typed))
            val high = form?.body?.let { min(free + typed, it.measuredHeight) } ?: return@run
            form?.cover(0, 0, 0, max(0, high - free), false)
            measure(wide, exactly(high))
        }
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        if (childCount < 2) return
        val right = r - l - paddingRight; val foot = b - t - paddingBottom
        val x = (paddingLeft + right - up.measuredWidth) / 2
        up.layout(x, paddingTop, x + up.measuredWidth, paddingTop + up.measuredHeight)
        if (down.visibility != GONE) down.layout(paddingLeft, foot - down.measuredHeight, right, foot)
        sheet?.run {
            if (visibility == GONE) return@run
            val at = if (this@Pane.layoutDirection == LAYOUT_DIRECTION_RTL) this@Pane.paddingLeft else right - measuredWidth // below the button that opens it
            layout(at, from + upper, at + measuredWidth, from + upper + measuredHeight)
        }
    }
}

/** A slim piece (a switch, a tray of chips) and the composer. */
class Foot @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : ViewGroup(c, a) {
    private val gap = Gp.px(c, GAP - 2)
    private val slim get() = getChildAt(0)
    private val box get() = getChildAt(1)
    private val both get() = !alone && slim.visibility != GONE
    private val wide get() = measuredWidth >= Gp.px(context, WIDE)

    /** There is no room for the slim piece. */
    var alone = false
        set(x) { if (x != field) { field = x; slim.visibility = if (x) INVISIBLE else VISIBLE; requestLayout() } }

    /** How far the slim piece has made way while you read: 0 it is there, 1 it is gone. Beside the composer it is in nobody's way. */
    fun leave(k: Float) {
        val by = if (wide) 0f else k
        slim.alpha = 1 - by
        slim.translationY = by * Gp.px(context, 30)
        slim.visibility = if (by >= 1f) INVISIBLE else VISIBLE
    }
    /** How much of its height that leaves free. */
    val saved get() = if (both && !wide) ((1 - slim.alpha) * (slim.height + gap)).toInt() else 0

    init { clipChildren = false }

    override fun onMeasure(ws: Int, hs: Int) {
        val w = MeasureSpec.getSize(ws)
        setMeasuredDimension(w, 0)
        if (both) slim.measure(most(if (wide) w * 2 / 5 else w), free)
        val beside = both && wide
        val above = if (both && !wide) slim.measuredHeight + gap else 0
        box.measure(exactly(if (beside) w - slim.measuredWidth - gap else w), if (MeasureSpec.getMode(hs) == MeasureSpec.UNSPECIFIED) free else most(MeasureSpec.getSize(hs) - above))
        setMeasuredDimension(w, max(box.measuredHeight + above, if (beside) slim.measuredHeight else 0))
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val w = r - l; val h = b - t
        val rtl = layoutDirection == LAYOUT_DIRECTION_RTL
        val x = if (both && wide && !rtl) w - box.measuredWidth else 0
        box.layout(x, h - box.measuredHeight, x + box.measuredWidth, h)
        if (!both) return slim.layout(0, 0, 0, 0)
        // Beside it, level with the last line of a composer that has grown.
        val at = if (!wide) (w - slim.measuredWidth) / 2 else if (rtl) w - slim.measuredWidth else 0
        val y = if (!wide) 0 else h - (min(box.measuredHeight, Gp.px(context, 62)) + slim.measuredHeight) / 2
        slim.layout(at, y, at + slim.measuredWidth, y + slim.measuredHeight)
    }
}

/** Cards of floating glass above each other. When there are more than there is room for it scrolls, and they dissolve at its edges. */
class Stack @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : ScrollView(c, a) {
    init {
        isVerticalScrollBarEnabled = false
        clipChildren = false
        overScrollMode = OVER_SCROLL_IF_CONTENT_SCROLLS
        setFadingEdgeLength(Gp.px(c, 28))
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        super.onLayout(changed, l, t, r, b)
        val more = (getChildAt(0)?.height ?: 0) > height
        if (more == isVerticalFadingEdgeEnabled) return
        isVerticalFadingEdgeEnabled = more
        setLayerType(if (more) LAYER_TYPE_HARDWARE else LAYER_TYPE_NONE, null) // on one of its own, or the page behind would dissolve as well
    }
}

/** What is asked, and the buttons to answer it: below, or beside it where it is wide. */
class Question @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : ViewGroup(c, a) {
    private val gap = Gp.px(c, 14)
    private val words get() = getChildAt(0)
    private val buttons get() = getChildAt(1)
    private val wide get() = measuredWidth >= Gp.px(context, WIDE)

    init { clipChildren = false; clipToPadding = false }

    override fun onMeasure(ws: Int, hs: Int) {
        val w = MeasureSpec.getSize(ws)
        setMeasuredDimension(w, 0)
        val inner = w - paddingLeft - paddingRight
        val there = if (wide) min(inner * 2 / 5, Gp.px(context, 340)) else inner
        val here = if (wide) inner - there - gap else inner
        buttons.measure(exactly(there), free)
        // With large letters on a small phone the line above the title would need two. It only says what the card shows anyway.
        findViewById<View>(R.id.confirmKicker)?.run {
            measure(free, free)
            visibility = if (measuredWidth > here - Gp.px(context, 52)) GONE else VISIBLE
        }
        words.measure(exactly(here), free)
        setMeasuredDimension(w, paddingTop + paddingBottom + if (wide) max(words.measuredHeight, buttons.measuredHeight) else words.measuredHeight + gap + buttons.measuredHeight)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val rtl = layoutDirection == LAYOUT_DIRECTION_RTL
        val right = r - l - paddingRight; val high = b - t - paddingTop - paddingBottom
        fun put(v: View, atEnd: Boolean, y: Int) {
            val x = if (atEnd != rtl) right - v.measuredWidth else paddingLeft
            v.layout(x, y, x + v.measuredWidth, y + v.measuredHeight)
        }
        put(words, false, paddingTop + if (wide) (high - words.measuredHeight) / 2 else 0)
        put(buttons, true, paddingTop + if (wide) (high - buttons.measuredHeight) / 2 else high - buttons.measuredHeight)
    }
}

/**
 * What scrolls behind the glass. A plain ScrollView takes all of itself for visible. Here its padding is what the glass, the bars and
 * the keyboard cover, so "scroll this into view" means into the part between them.
 */
class Page @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : ScrollView(c, a) {
    val body: View? get() = getChildAt(0)
    /** The last to move it was a finger, not the app. */
    var byHand = false
        private set

    init {
        isVerticalScrollBarEnabled = false
        clipToPadding = false
        clipChildren = false
    }

    /** How far it can be scrolled. Not at all before its tab was opened for the first time: it has no size then. */
    private val range get() = if (height == 0) 0 else max(0, (body?.height ?: 0) + paddingTop + paddingBottom - height)
    /** It rests on its last line, or nearly: [slack] pixels from it. */
    fun atEnd(slack: Int = Gp.px(context, 24)) = scrollY >= range - slack

    /** Glides to its last line and stays there while nobody scrolls. Unlike fullScroll() it leaves the cursor in the composer. */
    fun toEnd() { ends = true; go { range } }

    /** Glides to where all of [v] can be seen, or to its beginning when it is higher than that. */
    fun toAll(v: View) {
        ends = false
        go {
            val at = Rect(0, 0, v.width, v.height)
            offsetDescendantRectToMyCoords(v, at)
            min(range, min(at.top - paddingTop + spare, at.bottom - height + paddingBottom))
        }
    }

    /** Something new begins. */
    fun toStart() { ends = false; later = null; jump(0) }

    /** How much more than the padding says is free at the top, because what floated there has left. */
    var spare = 0

    /** To [where], which is worked out when everything has its place. */
    private fun go(where: () -> Int) {
        byHand = false
        if (isShown) post { if (Motion.on()) smoothScrollTo(0, where()) else jump(where()) }
        else { later = where; requestLayout() } // behind another tab: it is there when that one opens
    }

    /** There at once. If it was still gliding somewhere it stops here: otherwise the next frame would take it back onto that way. */
    private fun jump(y: Int) { own = true; scrollTo(0, y); smoothScrollBy(0, 0); own = false }

    private var later: (() -> Int)? = null
    /** It follows its last line, also while there is nothing to scroll yet. */
    private var ends = false
    /** It is putting itself in its place. */
    private var own = false
    private var stays = false
    private var pushed = 0
    private var covers = false
    private var glides = false

    /** How much of each side is covered. What you read stays where it is, and a page that rests on its last line goes on doing so. */
    fun cover(l: Int, t: Int, r: Int, b: Int, glide: Boolean) {
        if (l == paddingLeft && t == paddingTop && r == paddingRight && b == paddingBottom) return
        if (isLaidOut) {
            stays = stays || ends || range > 0 && atEnd() // asked again before it is laid out, it must not have forgotten
            pushed += t - paddingTop
            covers = covers || b > paddingBottom
            glides = glide
        }
        setPadding(l, t, r, b)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val was = (body?.top ?: 0) - scrollY
        own = true
        super.onLayout(changed, l, t, r, b)
        own = false
        val moved = later == null && (stays || pushed != 0)
        if (stays) jump(range)
        else if (pushed != 0 && scrollY > 0) scrollTo(0, scrollY + pushed)
        later?.let { jump(it()) }
        if (covers) (findFocus() as? EditText)?.let { f -> // the keyboard came for it: it must not cover it
            val at = Rect()
            f.getDrawingRect(at)
            offsetDescendantRectToMyCoords(f, at)
            scrollBy(0, computeScrollDeltaToGetChildRectOnScreen(at))
        }
        val by = was - ((body?.top ?: 0) - scrollY)
        if (moved && glides && by != 0 && isShown && Motion.on()) body?.run { // a piece of glass pushes it along, and not with a jolt
            translationY += by
            animate().translationY(0f).setDuration(420).setInterpolator(Glass.soft(context)).start()
        }
        stays = false; pushed = 0; covers = false; later = null
    }

    override fun computeScrollDeltaToGetChildRectOnScreen(rect: Rect): Int {
        val pale = if (isVerticalFadingEdgeEnabled) verticalFadingEdgeLength else 0 // where it dissolves it can't be read well either
        val top = scrollY + paddingTop + pale; val end = scrollY + height - paddingBottom - pale
        val by = when {
            rect.top < top || rect.height() > end - top -> rect.top - top // its beginning, where not all of it fits
            rect.bottom > end -> rect.bottom - end
            else -> 0
        }
        return (scrollY + by).coerceIn(0, max(scrollY, range)) - scrollY
    }

    // Whoever moves it up wants to read something there: a finger, a keyboard, a screen reader. Then it stops following its end.
    override fun onScrollChanged(x: Int, y: Int, wasX: Int, wasY: Int) {
        super.onScrollChanged(x, y, wasX, wasY)
        if (y < wasY && !own) ends = false
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun dispatchTouchEvent(e: MotionEvent): Boolean {
        if (e.actionMasked == MotionEvent.ACTION_DOWN) { byHand = true; if (!atEnd()) ends = false } // it was on its way there, and is held
        return super.dispatchTouchEvent(e)
    }
}

/** An icon, words and a button. Where the words would get too little room between the other two, the button goes below them. */
class Row @JvmOverloads constructor(c: Context, a: AttributeSet? = null) : ViewGroup(c, a) {
    private val gap = Gp.px(c, 12)
    private var below = false

    init { clipChildren = false }

    override fun onMeasure(ws: Int, hs: Int) {
        val w = MeasureSpec.getSize(ws)
        val icon = getChildAt(0); val words = getChildAt(1); val button = getChildAt(2)
        icon.measure(exactly(icon.layoutParams.width), exactly(icon.layoutParams.height))
        button.measure(free, free)
        val beside = w - icon.measuredWidth - gap
        words.measure(free, free)
        below = beside - gap - button.measuredWidth < min(words.measuredWidth, (Gp.px(context, 150) * resources.configuration.fontScale).toInt())
        words.measure(exactly(if (below) beside else beside - gap - button.measuredWidth), free)
        val high = max(words.measuredHeight, icon.measuredHeight)
        setMeasuredDimension(w, if (below) high + gap + button.measuredHeight else max(high, button.measuredHeight))
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        val icon = getChildAt(0); val words = getChildAt(1); val button = getChildAt(2)
        val w = r - l
        val high = if (below) max(words.measuredHeight, icon.measuredHeight) else b - t
        fun put(v: View, x: Int, y: Int) {
            val at = if (layoutDirection == LAYOUT_DIRECTION_RTL) w - x - v.measuredWidth else x
            v.layout(at, y, at + v.measuredWidth, y + v.measuredHeight)
        }
        put(icon, 0, (high - icon.measuredHeight) / 2)
        put(words, icon.measuredWidth + gap, (high - words.measuredHeight) / 2)
        put(button, if (below) icon.measuredWidth + gap else w - button.measuredWidth, if (below) high + gap else (high - button.measuredHeight) / 2)
    }
}

/** Cards of one size: two in a row, or all of them where it is wide. */
class Grid(c: Context) : ViewGroup(c) {
    private val gap = Gp.px(c, 10)
    private var n = 2

    init { clipChildren = false }

    override fun onMeasure(ws: Int, hs: Int) {
        val w = MeasureSpec.getSize(ws)
        n = if (w >= Gp.px(context, 560)) childCount else 2
        val each = (w - gap * (n - 1)) / n
        for (v in children) v.measure(exactly(each), free)
        val high = children.maxOf { it.measuredHeight }
        for (v in children) v.measure(exactly(each), exactly(high))
        val rows = (childCount + n - 1) / n
        setMeasuredDimension(w, rows * high + (rows - 1) * gap)
    }

    override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
        for ((i, v) in children.withIndex()) {
            val col = if (layoutDirection == LAYOUT_DIRECTION_RTL) n - 1 - i % n else i % n
            val x = col * (v.measuredWidth + gap); val y = i / n * (v.measuredHeight + gap)
            v.layout(x, y, x + v.measuredWidth, y + v.measuredHeight)
        }
    }
}
