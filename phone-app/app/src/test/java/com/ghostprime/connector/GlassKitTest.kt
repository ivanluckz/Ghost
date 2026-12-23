package com.ghostprime.connector

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.os.SystemClock
import android.view.ContextThemeWrapper
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import kotlin.math.abs

// What goes with the glass (GlassKit.kt): tabs with a gliding drop, a state's colour, how things give under the finger and swell out of a
// spot, and the painted glass of everything that scrolls.
@RunWith(AndroidJUnit4::class)
class GlassKitTest {
    @get:Rule val phone = Phone()

    private val c get() = ContextThemeWrapper(phone.app, R.style.Theme_GhostConnector)
    private fun px(dp: Int) = Gp.px(phone.app, dp)
    private fun light(b: Bitmap, x: Int, y: Int) = b.getPixel(x, y).let { Color.red(it) + Color.green(it) + Color.blue(it) } / 3

    // ---------- Choices ----------

    private fun tabs(desk: Desk) = GlassChoice(c).also { t ->
        t.set("Assistant", "Connection", "Control laptop")
        desk.addView(t, FrameLayout.LayoutParams(px(383), ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = px(14); topMargin = px(200) })
    }
    private val GlassChoice.all get() = (0 until childCount).map(::getChildAt)
    private val GlassChoice.drop get() = from to to
    private fun GlassChoice.at(i: Int) = getChildAt(i).let { it.left.toFloat() to it.right.toFloat() }

    @Test fun choicesAreOrdinaryButtons() {
        val desk = Desk(c)
        val t = tabs(desk)
        val told = ArrayList<Int>()
        t.onChoose = { told += it }
        phone.show(desk)
        assertEquals("nothing is chosen yet", -1 to listOf(false, false, false), t.chosen to t.all.map { it.isSelected })
        t.choose(0); phone.rest()
        assertEquals("choosing from code tells nobody", emptyList<Int>(), told)
        assertEquals("all as wide", 1, t.all.map { it.width }.map { it / 3 }.distinct().size)
        for (v in t.all) {
            val info = v.createAccessibilityNodeInfo()
            assertTrue("$info", info.className == Button::class.java.name && info.isClickable && info.isFocusable && info.isEnabled)
            assertEquals("TalkBack says which one is chosen", v === t.all[0], info.isSelected)
            assertTrue("${v.height} px high", v.height >= px(48))
        }
        t.all[2].performClick(); t.all[2].performClick(); phone.rest()
        assertEquals("picked twice, told once", listOf(2), told)
        assertEquals(listOf(false, false, true), t.all.map { it.isSelected })
        assertEquals(t.at(2), t.drop)
        t.set("One", "Two")
        assertEquals("new words, nothing chosen", -1, t.chosen)
        t.choose(1); phone.rest()
        assertEquals("the first one needs no way to go", t.at(1), t.drop)
    }

    @Test fun choicesFromALayoutFileFitIn() {
        // They come with a size and a style of their own, and with an id that other code knows.
        val t = GlassChoice(c)
        for (s in listOf("One", "Two words")) t.addView(Gp.text(c, R.style.Ghost_Tab, s).apply { id = View.generateViewId() },
            LinearLayout.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        phone.show(FrameLayout(c).apply { addView(t, FrameLayout.LayoutParams(px(300), ViewGroup.LayoutParams.WRAP_CONTENT)) })
        t.findViewById<View>(t.all[1].id).performClick(); phone.rest()
        assertTrue("equal, but for a pixel that can't be shared: ${t.all.map { it.width }}", abs(t.all[0].width - t.all[1].width) <= 1)
        assertEquals("the picked one has the drop", 1 to t.at(1), t.chosen to t.drop)
    }

    @Test fun aKeyboardSeesWhereItIs() {
        val desk = Desk(c)
        val t = tabs(desk)
        t.choose(0)
        phone.show(desk)
        val before = phone.shot()
        t.all[1].isFocusableInTouchMode = true
        t.all[1].requestFocus(); phone.rest()
        val p = t.all[1].place()
        assertTrue("a ring around it", light(phone.shot(), p.centerX(), p.top + 2) > light(before, p.centerX(), p.top + 2) + 60)
    }

    @Test fun theDropGlidesAndStretches() {
        phone.slowly()
        val desk = Desk(c)
        val t = tabs(desk)
        t.choose(0)
        phone.show(desk)
        phone.shot()
        val one = t.at(0).let { it.second - it.first }
        t.choose(2)
        assertEquals("it leaves from where it was", t.at(0), t.drop)
        var widest = 0f
        val way = ArrayList<Float>()
        repeat(40) {
            phone.rest(16)
            widest = maxOf(widest, t.to - t.from)
            way += t.to
            if (it == 8) phone.picture("glass-gliding")
            assertTrue("inside its track: ${t.drop}", t.from >= t.paddingLeft && t.to <= t.width - t.paddingRight)
        }
        assertTrue("on the way it is ${widest / one} choices wide", widest > 1.3f * one)
        assertTrue("it gets there without turning back: $way", way.zipWithNext().all { (a, b) -> b >= a - .02f * one })
        assertEquals(t.at(2), t.drop)
    }

    @Test fun wordsBendUnderTheDropAndKeepTheirColour() {
        phone.slowly()
        fun glide(quality: String): List<IntArray> {
            Glass.choose(phone.app, quality)
            val desk = Desk(c, Color.BLACK)
            val t = tabs(desk)
            t.choose(0)
            phone.show(desk)
            t.choose(2)
            val p = t.place()
            return List(8) {
                phone.rest(48)
                val b = phone.shot()
                IntArray(p.width() * p.height()).also { a -> b.getPixels(a, 0, p.width(), p.left, p.top, p.width(), p.height()) }
            }.also { phone.close() }
        }
        fun colour(p: Int) = maxOf(Color.red(p), Color.green(p), Color.blue(p)) - minOf(Color.red(p), Color.green(p), Color.blue(p))
        val (bent, plain) = glide("full") to glide("frosted")
        for (i in bent.indices) {
            val (a, b) = bent[i].maxOf(::colour) to plain[i].maxOf(::colour)
            assertTrue("frame $i: the strongest colour is $a with the lens and $b without", a <= b + 60)
        }
        val moved = bent.zip(plain).sumOf { (a, b) -> a.indices.count { abs(Color.green(a[it]) - Color.green(b[it])) > 40 } }
        assertTrue("letters look different through it: $moved pixels", moved > 300)
    }

    @Test fun aSecondTapTakesItAlong() {
        phone.slowly()
        val desk = Desk(c)
        val t = tabs(desk)
        t.choose(0)
        phone.show(desk)
        t.choose(2); phone.rest(112)
        val there = t.drop
        assertTrue("it is on its way: $there", there.second > t.at(0).second + 20 && there != t.at(2))
        t.choose(1)
        assertEquals("no jump", there, t.drop)
        phone.rest(16)
        assertTrue("and no jump after it: $there, ${t.drop}", abs(t.from - there.first) < t.getChildAt(0).width / 3)
        phone.rest()
        assertEquals(t.at(1), t.drop)
    }

    @Test fun withoutAnimationsEverythingIsThereAtOnce() {
        phone.animations(false)
        val desk = Desk(c)
        val t = tabs(desk)
        val v = desk.glass(Cut.CHIP, 20, 300, 120, 40).apply { glass.gives = true }
        val menu = desk.glass(Cut.PANEL, 20, 400, 200, 200)
        t.choose(0)
        phone.show(desk)
        t.choose(2); assertEquals("the drop", t.at(2), t.drop)
        v.glass.tint(Color.RED); assertEquals("the colour", 1f, v.glass.paint.tinted)
        press(v, 60, 20); assertEquals("the light", 1f, v.glass.paint.lit); assertEquals("nothing gives", 1f, v.scaleX)
        letGo(v); assertEquals("the light", 0f, v.glass.paint.lit)
        Glass.swell(menu, false); assertEquals("a menu", View.GONE, menu.visibility)
        Glass.swell(menu, true); assertEquals("a menu", listOf(View.VISIBLE, 1f, 1f), listOf(menu.visibility, menu.alpha, menu.scaleX))
    }

    @Test fun rightToLeft() {
        phone.slowly()
        val desk = Desk(c)
        val t = tabs(desk)
        t.layoutDirection = View.LAYOUT_DIRECTION_RTL
        t.choose(0)
        phone.show(desk)
        assertTrue("the first one is on the right", t.at(0).first > t.at(1).first && t.at(1).first > t.at(2).first)
        assertEquals(t.at(0), t.drop)
        t.choose(2); phone.rest(80)
        assertTrue("it goes to the left, and that edge leads: ${t.drop}", t.at(0).first - t.from > t.at(0).second - t.to)
        phone.rest()
        assertEquals(t.at(2), t.drop)
    }

    @Test fun largeWordsFit() {
        for (size in listOf(1f, 1.3f, 2f)) {
            RuntimeEnvironment.setFontScale(size)
            val desk = Desk(c)
            val t = tabs(desk)
            t.choose(2)
            val mode = GlassChoice(c).also { m ->
                m.set("Talk", "Just do it"); m.glass.trim = px(5); m.choose(1)
                desk.addView(m, FrameLayout.LayoutParams(px(230), ViewGroup.LayoutParams.WRAP_CONTENT).apply { leftMargin = px(14); topMargin = px(320) })
            }
            phone.show(desk)
            phone.picture("glass-words-$size")
            assertEquals("cut off at $size", emptyList<String>(), desk.cut())
            for (g in listOf(t, mode)) assertEquals("all as high at $size", 1, g.all.map { it.height }.distinct().size)
            assertEquals("hard to read at $size", emptyList<String>(), phone.faint(t, mode))
            phone.close()
        }
        RuntimeEnvironment.setFontScale(1f)
    }

    // ---------- A state's colour ----------

    @Test fun aColourComesAndGoes() {
        phone.slowly()
        val desk = Desk(c)
        val v = desk.glass(Cut.CHIP, 20, 300, 120, 40)
        phone.show(desk)
        fun look() = phone.shot().getPixel(v.place().centerX(), v.place().centerY())
        val plain = look()
        v.glass.tint(Gp.color(c, R.color.gp_success))
        phone.rest(160)
        assertTrue("half way: ${v.glass.paint.tinted}", v.glass.paint.tinted in .1f..<1f)
        phone.rest()
        val green = look()
        assertTrue("green now: ${Integer.toHexString(green)}", Color.green(green) > Color.red(green) + 8 && Color.green(green) > Color.green(plain) + 8)
        // Another one while it changes: it goes on from the colour it has.
        v.glass.tint(Gp.color(c, R.color.gp_warn)); phone.rest(160)
        val mixed = v.glass.paint.tint
        v.glass.tint(Gp.color(c, R.color.gp_accent))
        assertEquals("no jump", mixed, v.glass.paint.tint)
        phone.rest()
        assertEquals(Gp.color(c, R.color.gp_accent), v.glass.paint.tint)
        v.glass.tint(null); phone.rest()
        assertEquals("plain again", plain, look())
        v.glass.tint(Color.BLUE, animate = false)
        assertEquals("at once", 1f, v.glass.paint.tinted)
    }

    // ---------- Under the finger ----------

    private var down = 0L
    private fun send(v: View, what: Int, x: Int, y: Int) =
        MotionEvent.obtain(down, SystemClock.uptimeMillis(), what, px(x).toFloat(), px(y).toFloat(), 0).let { e -> v.dispatchTouchEvent(e).also { e.recycle() } }
    private fun press(v: View, x: Int, y: Int): Boolean { down = SystemClock.uptimeMillis(); return send(v, MotionEvent.ACTION_DOWN, x, y) }
    private fun letGo(v: View) = send(v, MotionEvent.ACTION_UP, 0, 0)

    @Test fun glassLightsUpAndGivesUnderTheFinger() {
        phone.slowly()
        val desk = Desk(c, Color.BLACK)
        val v = desk.glass(Cut.BAR, 14, 300, 383, 56).apply { glass.gives = true }
        phone.show(desk)
        val before = phone.shot()
        press(v, 60, 28); phone.rest(200)
        assertTrue("it gives: ${v.scaleX}", v.scaleX < .995f)
        val lit = phone.shot()
        fun more(x: Int) = light(lit, px(14 + x), px(328)) - light(before, px(14 + x), px(328))
        assertTrue("light at the finger (${more(60)}), none far from it (${more(330)})", more(60) > 8 && more(330) <= 1)
        send(v, MotionEvent.ACTION_MOVE, 330, 28); phone.rest(16)
        phone.picture("glass-under-the-finger")
        assertTrue("it follows", light(phone.shot(), px(14 + 330), px(328)) > light(before, px(14 + 330), px(328)) + 8)
        letGo(v)
        var most = 0f
        repeat(50) { phone.rest(16); most = maxOf(most, v.scaleX) }
        assertTrue("it springs past its size ($most) and settles", most > 1f)
        assertEquals(1f, v.scaleX, .0001f)
        assertTrue("as before", before.pixels().contentEquals(phone.shot().pixels()))
        // Something else took the gesture over, and the piece disappears under the finger.
        press(v, 60, 28); phone.rest(100); send(v, MotionEvent.ACTION_CANCEL, 60, 28); phone.rest()
        assertEquals(0f to 1f, v.glass.paint.lit to v.scaleX)
        press(v, 60, 28); phone.rest(100); desk.removeView(v)
        assertEquals("gone, and not half pressed", 0f to 1f, v.glass.paint.lit to v.scaleX)
    }

    @Test fun aTapBetweenTheButtonsGoesNoFurther() {
        val desk = Desk(c, Color.BLACK)
        var hits = 0
        desk.backdrop.getChildAt(0).setOnClickListener { hits++ }
        val bar = desk.glass(Cut.BAR, 14, 300, 383, 56)
        var pressed = 0
        bar.addView(Button(c).apply { setOnClickListener { pressed++ } }, LinearLayout.LayoutParams(px(60), px(48)))
        phone.show(desk)
        fun tap(x: Int, y: Int) { press(desk, x, y); phone.rest(50); send(desk, MotionEvent.ACTION_UP, x, y); phone.rest() }
        tap(200, 328); assertEquals("on the glass", 0 to 0, hits to pressed)
        tap(40, 328); assertEquals("on its button", 0 to 1, hits to pressed)
        tap(200, 500); assertEquals("beside it", 1 to 1, hits to pressed)
        assertTrue("the glass itself is no button for TalkBack or the agent", !bar.isClickable && !bar.createAccessibilityNodeInfo().isClickable)
    }

    @Test fun buttonsGiveAndSpringBack() {
        phone.slowly()
        val desk = Desk(c)
        val b = desk.put(Button(c), 20, 300, 100, 48)
        Glass.give(b)
        phone.show(desk)
        b.isPressed = true; phone.rest(200)
        assertEquals("3.4 dp less wide", 1 - 3.4f / 100, b.scaleX, .002f)
        b.isPressed = false
        var most = 0f
        repeat(50) { phone.rest(16); most = maxOf(most, b.scaleX) }
        assertTrue("$most", most > 1.002f)
        assertEquals(1f, b.scaleX, .0001f)
    }

    @Test fun menusSwellOutOfASpot() {
        phone.slowly()
        val desk = Desk(c)
        val menu = desk.glass(Cut.PANEL, 20, 300, 240, 200).apply { visibility = View.GONE }
        phone.show(desk)
        Glass.swell(menu, true, 1f, 0f); phone.rest(48)
        assertTrue("small and faint at first: ${menu.scaleX}, ${menu.alpha}", menu.isShown && menu.scaleX < 1 && menu.alpha < 1)
        assertEquals("out of its upper right corner", menu.width.toFloat() to 0f, menu.pivotX to menu.pivotY)
        phone.picture("glass-swelling")
        phone.rest()
        assertEquals(listOf(1f, 1f, 1f), listOf(menu.scaleX, menu.scaleY, menu.alpha))
        assertEquals("it shows glass", GlassBody.DEEP, menu.glass.paint.also { phone.shot() }.body)
        Glass.swell(menu, false); phone.rest(80)
        assertTrue("on its way out", menu.isShown && menu.alpha < 1)
        Glass.swell(menu, true); phone.rest() // changed one's mind
        assertEquals(listOf(View.VISIBLE, 1f, 1f), listOf(menu.visibility, menu.alpha, menu.scaleX))
        Glass.swell(menu, false); phone.rest()
        assertEquals("gone, and ready for the next time", listOf(View.GONE, 1f, 1f), listOf(menu.visibility, menu.alpha, menu.scaleX))
        Glass.swell(menu, false); phone.rest()
        assertEquals(View.GONE, menu.visibility)
    }

    // ---------- Painted glass ----------

    @Test fun everyViewHasGlassOfItsOwn() {
        // Android keeps one drawable for each XML file and copies it for every view.
        for (file in listOf(R.drawable.glass_tile, R.drawable.glass_well, R.drawable.glass_button, R.drawable.glass_primary)) {
            val name = phone.app.resources.getResourceEntryName(file)
            val desk = Desk(c)
            val wide = desk.put(View(c).apply { setBackgroundResource(file) }, 20, 100, 300, 48)
            phone.show(desk)
            val alone = phone.shot()
            val small = desk.put(View(c).apply { setBackgroundResource(file) }, 20, 200, 48, 48)
            phone.rest(); phone.shot()
            wide.invalidate(); phone.rest()
            assertNotSame(wide.background, small.background)
            val p = wide.place()
            val now = phone.shot()
            assertTrue("$name is as wide as its view, whatever else there is", (p.left until p.right step 5).all { alone.getPixel(it, p.centerY()) == now.getPixel(it, p.centerY()) })
            phone.close()
        }
        val (a, b) = List(2) { ContextCompat.getDrawable(c, R.drawable.glass_tile) as GlassDrawable }
        a.tint(Color.RED); a.radius = 3f
        assertEquals("a colour on one stays there", 0f, b.tinted)
        assertTrue(b.radius != 3f)
    }

    @Test fun paintedGlassHasTheColoursOfTheHour() {
        fun middle(): Double {
            val d = ContextCompat.getDrawable(c, R.drawable.glass_tile)!!
            val b = Bitmap.createBitmap(200, 100, Bitmap.Config.ARGB_8888)
            d.setBounds(0, 0, 200, 100)
            Canvas(b).apply { drawColor(Gp.color(c, R.color.gp_lg_wall)); d.draw(this) }
            return ColorUtils.calculateLuminance(b.getPixel(100, 50))
        }
        val night = middle(); phone.look(false)
        val day = middle(); phone.look(true)
        assertTrue("$night by Night, $day by Day", night < .05 && day > .7)
        assertEquals("and Night again", night, middle(), 0.0)
    }

    @Test fun theLightRunsAroundTheRealShape() {
        for ((w, h) in listOf(400 to 120, 120 to 400, 200 to 200)) {
            val r = 60
            val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            GlassDrawable(c, r.toFloat(), GlassBody.CLEAR).apply { setBounds(0, 0, w, h) }.draw(Canvas(b))
            /** The rim in the middle of a corner's curve: how much light is on it. */
            fun rim(left: Boolean, top: Boolean): Int {
                val d = r - (r - 1.5f) * .7071f
                return Color.alpha(b.getPixel((if (left) d else w - d).toInt(), (if (top) d else h - d).toInt()))
            }
            val (upper, lower) = rim(left = true, top = true) to rim(left = false, top = false)
            val sides = rim(left = false, top = true) to rim(left = true, top = false)
            assertTrue("$w by $h: $upper at the upper left, $lower at the lower right, $sides at the other two", upper > lower && lower > maxOf(sides.first, sides.second) - 40 && upper > maxOf(sides.first, sides.second) + 20)
        }
    }

    @Test fun oddSizesOfPaintedGlass() {
        val b = Bitmap.createBitmap(50, 50, Bitmap.Config.ARGB_8888)
        for (body in GlassBody.entries) for ((w, h) in listOf(0 to 0, 1 to 1, 2 to 40, 40 to 1, 5 to 5)) for (radius in listOf(0f, 3f, 999f))
            GlassDrawable(c, radius, body).apply { setBounds(0, 0, w, h); tint(Color.RED, .5f); alpha = 100; draw(Canvas(b)); getOutline(android.graphics.Outline()) }
    }
}
