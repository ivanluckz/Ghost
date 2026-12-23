package com.ghostprime.connector

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.graphics.RenderNode
import android.os.PowerManager
import android.view.ContextThemeWrapper
import android.view.View
import android.view.ViewGroup
import android.widget.FrameLayout
import android.widget.LinearLayout
import androidx.core.graphics.ColorUtils
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min

// The glass itself (Glass.kt): what each level draws, that words on it can be read over anything, that it follows what moves behind it
// and costs nothing while nothing does, and that no size, place or window breaks it. The pictures (build/screens/glass-*.png) are for people.
@RunWith(AndroidJUnit4::class)
class GlassTest {
    @get:Rule val phone = Phone()

    private val c get() = ContextThemeWrapper(phone.app, R.style.Theme_GhostConnector)
    private fun px(dp: Int) = Gp.px(phone.app, dp)
    private fun looks(each: (String) -> Unit) { for (look in listOf("night", "day")) { phone.look(look == "night"); each(look) } }
    private val GlassPage.pieces get() = (0 until childCount).map(::getChildAt).filter { it is GlassPiece }

    // ---------- The pictures ----------

    /** The page with every kind of glass, by Night and by Day. Its words have to be readable wherever it is scrolled. */
    private fun page(name: String, quality: String, tier: GlassTier) = looks { look ->
        Prefs.saveGlass(phone.app, quality)
        val page = GlassPage(c)
        phone.show(page)
        assertEquals("what is drawn", tier, Glass.tier)
        page.scroll.scrollTo(0, px(90)); phone.rest(50)
        phone.picture("glass-$name-$look")
        assertEquals("cut off", emptyList<String>(), page.cut())
        for (y in 0..520 step 65) {
            page.scroll.scrollTo(0, px(y)); phone.rest(16)
            assertEquals("hard to read by $look, scrolled to $y dp", emptyList<String>(), phone.faint(*page.pieces.toTypedArray()))
        }
        phone.close()
    }

    @Test fun full() = page("full", "full", GlassTier.FULL)
    @Test fun frosted() = page("frosted", "frosted", GlassTier.FROSTED)
    @Test fun solid() = page("solid", "solid", GlassTier.SOLID)
    @Config(sdk = [31]) @Test fun android12HasNoShaders() = page("android-12", "full", GlassTier.FROSTED)
    @Config(sdk = [30]) @Test fun android11HasNoBlur() = page("android-11", "full", GlassTier.SOLID)
    @Config(qualifiers = "+land") @Test fun sideways() {
        val page = GlassPage(c)
        phone.show(page)
        phone.picture("glass-sideways")
        assertEquals("hard to read", emptyList<String>(), phone.faint(page.header, page.tabs, page.composer))
    }

    // ---------- Words ----------

    /** The worst contrast of [text] anywhere on [v] that is at least 8 dp inside its rounded edge: words never sit further out. */
    private fun worst(b: IntArray, wide: Int, v: View, radius: Float, text: Int): Double {
        val p = v.place()
        val r = radius.coerceAtMost(min(p.width(), p.height()) / 2f)
        val seen = HashSet<Int>()
        for (y in p.top until p.bottom step 3) for (x in p.left until p.right step 3) {
            val dx = max(p.left + r - x, x - (p.right - r)); val dy = max(p.top + r - y, y - (p.bottom - r))
            if (r - (if (dx > 0 && dy > 0) hypot(dx, dy) else max(dx, dy)) >= px(8)) seen += b[y * wide + x]
        }
        return seen.minOf { ColorUtils.calculateContrast(text, it) }
    }

    private fun readable(what: String, b: IntArray, v: View, radius: Float, vararg text: Int) {
        for (id in text) worst(b, v.rootView.width, v, radius, Gp.color(c, id)).let { assertTrue("${phone.app.resources.getResourceEntryName(id)} on $what: %.2f to 1".format(it), it >= 4.5) }
    }

    /** At every quality, and once more as on Android 12, without shaders. */
    private fun qualities(each: (String) -> Unit) {
        for (quality in listOf("full", "frosted", "solid")) { Glass.choose(phone.app, quality); each(quality) }
        Glass.canShade = false
        Glass.choose(phone.app, "frosted"); each("frosted without shaders")
        Glass.canShade = null
    }

    @Test fun wordsCanBeReadOverAnything() = looks { look ->
        val desk = Desk(c, Color.WHITE)
        val pieces = ArrayList<Pair<String, GlassLayout>>()
        var top = 30
        for ((cut, high) in listOf(Cut.CHIP to 32, Cut.CHIP to 40, Cut.BAR to 48, Cut.BAR to 62, Cut.PANEL to 120, Cut.PANEL to 220, Cut.SHEET to 180)) {
            for ((i, state) in listOf(null, R.color.gp_accent, R.color.gp_warn, R.color.gp_success).withIndex())
                pieces += "$cut $high dp high, ${state?.let(phone.app.resources::getResourceEntryName)}" to desk.glass(cut, 2 + 102 * i, top, 98, high).apply {
                    glass.lift = 0f // no shadows on the neighbours
                    state?.let { glass.tint(Gp.color(c, it), false) }
                }
            top += high + 8
        }
        phone.show(desk)
        for ((what, colour) in listOf("white" to Color.WHITE, "black" to Color.BLACK, "a red button" to Gp.color(c, R.color.gp_accent), "yellow" to 0xFFFFD23F.toInt(), "blue" to Color.BLUE)) {
            desk.backdrop.getChildAt(0).setBackgroundColor(colour)
            qualities { quality ->
                val b = phone.shot().pixels()
                for ((kind, v) in pieces) readable("$kind, over $what by $look, $quality", b, v, v.glass.radius, R.color.gp_text_1, R.color.gp_text_2)
            }
        }
        phone.close()
    }

    /** Where the wall is hardest to read on: the brightest fold of the silk by Night, the darkest one by Day. */
    private fun hardest(look: String, desk: Desk): Pair<Int, Int> {
        val small = Bitmap.createBitmap(desk.width / 20, desk.height / 20, Bitmap.Config.ARGB_8888)
        Canvas(small).apply { scale(.05f, .05f); desk.backdrop.wall!!.draw(this) }
        val spots = (0 until small.width * small.height).associateWith { ColorUtils.calculateLuminance(small.getPixel(it % small.width, it / small.width)) }
        val at = (if (look == "night") spots.maxBy { it.value } else spots.minBy { it.value }).key
        return at % small.width * 20 to at / small.width * 20
    }

    @Test fun wordsCanBeReadOverTheSilk() = looks { look ->
        val desk = Desk(c)
        val piece = desk.glass(Cut.BAR, 0, 0, 140, 56)
        val tile = desk.put(View(c), 0, 0, 140, 90)
        phone.show(desk)
        val (x, y) = hardest(look, desk)
        for (v in listOf(piece, tile)) {
            v.x = (x - v.width / 2f).coerceIn(0f, desk.width - v.width.toFloat())
            v.y = (y - px(12)).toFloat().coerceIn(0f, desk.height - v.height.toFloat()) // the glass is brightest near its top
        }
        tile.visibility = View.GONE
        qualities { quality ->
            for (cut in Cut.entries) {
                piece.glass.cut = cut; phone.rest(16)
                readable("$cut over the silk by $look, $quality", phone.shot().pixels(), piece, piece.glass.radius, R.color.gp_text_1, R.color.gp_text_2)
            }
        }
        piece.visibility = View.GONE; tile.visibility = View.VISIBLE
        for (body in listOf(GlassBody.TILE, GlassBody.HOT, GlassBody.WELL, GlassBody.COVER, GlassBody.SOLID)) {
            tile.background = GlassDrawable(c, px(20).toFloat(), body); phone.rest(16)
            readable("$body over the silk by $look", phone.shot().pixels(), tile, px(20).toFloat(), R.color.gp_text_1, R.color.gp_text_2)
        }
        phone.close()
    }

    // ---------- What each level draws ----------

    private fun light(b: Bitmap, x: Int, y: Int) = b.getPixel(x, y).let { Color.red(it) + Color.green(it) + Color.blue(it) } / 3

    @Test fun fullBendsFrostedBlursSolidHides() {
        // Black with a white line under the bar, 13 to 19 dp below its top edge. The curve of the rim shows it 3 dp below the edge.
        fun shot(quality: String, line: Boolean): Triple<Int, Int, Int> {
            Glass.choose(phone.app, quality)
            val desk = Desk(c, Color.BLACK)
            if (line) desk.backdrop.addView(View(c).apply { setBackgroundColor(Color.WHITE) }, FrameLayout.LayoutParams(MATCH, px(6)).apply { topMargin = px(313) })
            desk.glass(Cut.BAR, 14, 300, 383, 56)
            phone.show(desk)
            val b = phone.shot()
            phone.close()
            return Triple(light(b, px(200), px(303)), light(b, px(200), px(316)), light(b, px(200), px(345)))
        }
        fun change(quality: String) = shot(quality, true).let { a -> shot(quality, false).let { b -> Triple(a.first - b.first, a.second - b.second, a.third - b.third) } }
        val full = change("full"); val frosted = change("frosted"); val solid = change("solid")
        assertTrue("the rim shows what lies further in: $full, only blurred $frosted", full.first > 20 && full.first > 4 * frosted.first)
        assertTrue("blur spreads it: $frosted", frosted.second in 8..60 && frosted.first < frosted.second)
        assertEquals("nothing shows through a solid body", Triple(0, 0, 0), solid)
    }

    @Test fun theMiddleIsCalm() {
        // Stripes, 4 dp black and 4 dp white: the hardest thing to read over.
        class Stripes(c: Context) : View(c) {
            override fun onDraw(canvas: Canvas) {
                canvas.drawColor(Color.BLACK)
                val p = android.graphics.Paint().apply { color = Color.WHITE }
                for (x in 0..width step px(8)) canvas.drawRect(x.toFloat(), 0f, x + px(4).toFloat(), height.toFloat(), p)
            }
        }
        fun spread(b: Bitmap, y: Int) = (px(60)..px(340)).map { light(b, it, px(y)) }.let { it.max() - it.min() }
        for (quality in listOf("full", "frosted", "solid")) {
            Glass.choose(phone.app, quality)
            val desk = Desk(c)
            desk.backdrop.addView(Stripes(c))
            desk.glass(Cut.BAR, 14, 300, 383, 56)
            phone.show(desk)
            val b = phone.shot()
            assertTrue("$quality: ${spread(b, 328)} between the stripes in the middle", spread(b, 328) <= if (quality == "solid") 1 else 5)
            assertEquals("and beside it", 255, spread(b, 280))
            phone.close()
        }
    }

    @Test fun theRimSplitsColoursALittle() {
        // White from 8.6 dp below the top edge on: the curve shows that place all over the rim, red from further in than blue.
        val desk = Desk(c, Color.BLACK)
        desk.backdrop.addView(View(c).apply { setBackgroundColor(Color.WHITE) }, FrameLayout.LayoutParams(MATCH, px(8)).apply { topMargin = px(300) + px(86) / 10 })
        desk.glass(Cut.CHIP, 14, 300, 383, 40)
        phone.show(desk)
        fun red(quality: String, y: Int): Int { Glass.choose(phone.app, quality); return phone.shot().getPixel(px(200), px(300) + px(y)).let { Color.red(it) - Color.blue(it) } }
        val (rim, plain) = listOf("full", "frosted").map { red(it, 2) }
        assertTrue("at the rim red is $rim over blue, $plain without a lens", rim >= plain + 6)
        assertTrue("and in the middle nothing is split", abs(red("full", 20) - red("frosted", 20)) <= 1)
    }

    // ---------- Following what is behind ----------

    /** Every pixel of [v]'s place that differs by more than [by]. */
    private fun apart(a: Bitmap, b: Bitmap, at: Rect, by: Int = 0): Int {
        val one = a.pixels(); val two = b.pixels()
        var n = 0
        for (y in max(0, at.top) until min(a.height, at.bottom)) for (x in max(0, at.left) until min(a.width, at.right)) {
            val p = one[y * a.width + x]; val q = two[y * a.width + x]
            if (p != q && max(abs(Color.red(p) - Color.red(q)), max(abs(Color.green(p) - Color.green(q)), abs(Color.blue(p) - Color.blue(q)))) > by) n++
        }
        return n
    }

    @Test fun scrollingMakesNothingAnew() {
        val page = GlassPage(c)
        phone.show(page)
        val before = phone.shot()
        val made = Glass.made; val filmed = Glass.filmed; val nudged = Glass.nudged
        for (y in 1..12) { page.scroll.scrollTo(0, y * 60); phone.rest(16); phone.shot() }
        assertEquals("effects made for 12 frames", made, Glass.made)
        assertEquals("pieces recorded for 12 frames", filmed, Glass.filmed)
        assertEquals("every piece is told every time", nudged + 12 * page.pieces.size, Glass.nudged)
        val after = phone.shot()
        for (v in page.pieces) assertTrue("the glass shows something else now", apart(before, after, v.place()) > 500)

        // And it is the same as on a page that was never anywhere else.
        for (v in page.pieces) v.invalidate()
        page.backdrop.invalidate()
        page.backdrop.wall = GlassWall(c)
        assertEquals("pixels that a fresh drawing has differently", 0, apart(after, phone.shot(), page.place()))
    }

    @Test fun onlyTheGlassOverAChangeIsMadeAgain() {
        val desk = Desk(c)
        val row = LinearLayout(c)
        val dot = View(c).apply { setBackgroundColor(Color.WHITE) }
        row.addView(dot, LinearLayout.LayoutParams(px(8), px(8)))
        desk.backdrop.addView(row, FrameLayout.LayoutParams(px(200), px(30)).apply { topMargin = px(320); leftMargin = px(40) })
        desk.glass(Cut.PANEL, 14, 300, 383, 120)
        val bar = desk.glass(Cut.BAR, 14, 760, 383, 56)
        val caret = View(c)
        bar.addView(caret, LinearLayout.LayoutParams(px(2), px(20)))
        phone.show(desk)
        phone.shot()
        fun told(change: () -> Unit): Int { val n = Glass.nudged; change(); phone.rest(16); phone.shot(); return Glass.nudged - n }
        val filmed = Glass.filmed
        assertEquals("a dot turns red under the panel", 1, told { dot.setBackgroundColor(Color.RED) })
        assertEquals("it moves", 1, told { dot.translationX = 40f })
        assertEquals("nothing happens", 0, told {})
        assertEquals("a caret blinks on the bar", 0, told { caret.setBackgroundColor(Color.WHITE) })
        assertEquals("the whole row changes, and it could have been anywhere", 2, told { row.setBackgroundColor(Color.BLUE) })
        assertEquals("pieces recorded anew", filmed, Glass.filmed)
    }

    @Test fun aPartDrawnAgainFitsTheRest() {
        // On a phone only the spot that changed is drawn again, through a clip. The rim looks further in than such a spot reaches.
        class Part(c: Context) : FrameLayout(c) {
            var only: Rect? = null
            override fun dispatchDraw(canvas: Canvas) {
                val n = canvas.save()
                only?.let { canvas.clipRect(it) }
                super.dispatchDraw(canvas)
                canvas.restoreToCount(n)
            }
        }
        val desk = Desk(c)
        desk.backdrop.addView(GlassPage(c))
        val pieces = Cut.entries.mapIndexed { i, k -> desk.glass(k, 14, 80 + 200 * i, 383, 120).apply { glass.lift = 0f } }
        val part = Part(c)
        part.addView(desk)
        phone.show(part)
        val whole = phone.shot()
        for (v in pieces) for (spot in listOf(Rect(300, 0, 360, 24), Rect(0, 140, 24, 200), Rect(400, 120, 430, 180))) {
            val at = Rect(spot).apply { offset(v.place().left, v.place().top) }
            part.only = at; part.invalidate()
            assertEquals("pixels that differ at $spot of ${v.glass.cut}", 0, apart(whole, phone.shot(), at))
        }
    }

    @Test fun glassThatMovesShowsWhatIsBehindItNow() {
        fun desk() = Desk(c).apply { backdrop.addView(GlassPage(c)) }
        for ((what, move) in listOf<Pair<String, (View) -> Unit>>("moved" to { v -> v.translationY = px(200).toFloat() }, "its parent moved" to { v -> (v.parent as View).translationY = px(200).toFloat() })) {
            val a = desk()
            val holder = a.put(FrameLayout(c), 0, 0, 411, 891)
            val v = GlassLayout(c).apply { glass.cut = Cut.PANEL; glass.radius = px(24).toFloat() }
            holder.addView(v, FrameLayout.LayoutParams(px(300), px(120)).apply { leftMargin = px(50); topMargin = px(150) })
            phone.show(a)
            phone.shot()
            move(v); phone.rest(16)
            val moved = phone.shot()
            phone.close()

            val b = desk()
            val there = b.glass(Cut.PANEL, 50, 350, 300, 120)
            phone.show(b)
            assertEquals("$what: pixels that differ from a piece that was always there", 0, apart(moved, phone.shot(), there.place(), 1))
            phone.close()
        }
    }

    @Test fun turnedGlassStillShowsWhatIsBehindIt() {
        val desk = Desk(c, Color.BLACK)
        desk.backdrop.addView(View(c).apply { setBackgroundColor(Color.WHITE) }, FrameLayout.LayoutParams(px(205), MATCH))
        val v = desk.glass(Cut.BAR, 14, 300, 383, 90)
        phone.show(desk)
        for (turn in listOf(0f, 180f, 8f)) {
            v.rotation = turn; phone.rest(16)
            val b = phone.shot()
            assertTrue("bright on the left, dark on the right, turned by $turn", light(b, px(100), px(345)) > light(b, px(310), px(345)) + 15)
        }
        v.scaleX = 0f; phone.rest(16); phone.shot() // squashed flat: there is nothing to see, and nothing to work out
        v.rotation = 0f; v.scaleX = 1f; phone.rest(16)
        assertEquals(GlassBody.CLEAR, v.glass.paint.also { phone.shot() }.body)
    }

    @Test fun glassLooksThroughThePageThatIsShown() {
        val desk = FrameLayout(c)
        val pages = listOf(Color.WHITE, Color.BLACK).map { colour -> FrameLayout(c).apply { addView(GlassBackdrop(c).apply { addView(View(c).apply { setBackgroundColor(colour) }) }) } }
        pages.forEach(desk::addView)
        val bar = GlassLayout(c)
        desk.addView(bar, FrameLayout.LayoutParams(px(300), px(60)).apply { topMargin = px(300) })
        phone.show(desk)
        fun seen(which: Int): Int { pages.forEachIndexed { i, p -> p.visibility = if (i == which) View.VISIBLE else View.GONE }; phone.rest(16); return light(phone.shot(), px(150), px(330)) }
        val white = seen(0); val black = seen(1)
        assertTrue("$white over the white page, $black over the black one", white > black + 15)
        assertEquals("and back", white, seen(0))
        pages[1].visibility = View.VISIBLE; phone.rest(16)
        assertEquals("the upper one of two", black, light(phone.shot(), px(150), px(330)))
        desk.removeView(pages[1]); phone.rest(16)
        assertEquals("and the lower one when that is gone", white, light(phone.shot(), px(150), px(330)))
    }

    @Test fun aBackdropIsFoundHoweverDeepItLies() {
        val b = GlassBackdrop(c)
        val page = FrameLayout(c).apply { addView(View(c)); addView(LinearLayout(c).apply { addView(b, LinearLayout.LayoutParams(MATCH, MATCH)) }) }
        val pages = FrameLayout(c).apply { addView(page); addView(FrameLayout(c).apply { addView(GlassBackdrop(c)); visibility = View.GONE }) }
        val bar = GlassLayout(c)
        phone.show(FrameLayout(c).apply { addView(pages); addView(FrameLayout(c).apply { addView(bar, FrameLayout.LayoutParams(px(300), px(56)).apply { topMargin = px(100) }) }) })
        phone.shot()
        assertEquals(GlassBody.CLEAR, bar.glass.paint.body)
        b.visibility = View.INVISIBLE; phone.rest(); phone.shot()
        assertEquals("nothing to look through", GlassBody.SOLID, bar.glass.paint.body)
    }

    @Test fun glassOverAPageShowsThatPagesGlassToo() {
        // A backdrop around a whole screen that has one of its own, for a sheet over everything.
        fun shot(bar: Boolean): Bitmap {
            val all = FrameLayout(c)
            val outer = GlassBackdrop(c).apply { wall = null }
            outer.addView(Desk(c, Color.BLACK).apply { if (bar) glass(Cut.BAR, 40, 420, 330, 60).glass.tint(Color.RED, false) })
            all.addView(outer)
            all.addView(GlassLayout(c).apply { glass.cut = Cut.SHEET }, FrameLayout.LayoutParams(MATCH, px(300)).apply { topMargin = px(300) })
            phone.show(all)
            return phone.shot().also { phone.close() }
        }
        val with = shot(true); val without = shot(false)
        assertTrue("the red bar glows through the sheet", Color.red(with.getPixel(px(200), px(450))) > Color.red(without.getPixel(px(200), px(450))) + 8)
    }

    // ---------- Nothing breaks it ----------

    @Test fun glassInsideGlassIsPainted() {
        // A switch in a sheet of settings. With a lens of its own it would show the chat, as if the sheet had a hole.
        val desk = Desk(c, Color.BLACK)
        desk.backdrop.addView(View(c).apply { setBackgroundColor(Color.WHITE) }, FrameLayout.LayoutParams(px(60), MATCH).apply { leftMargin = px(150) })
        val sheet = desk.glass(Cut.SHEET, 14, 300, 383, 220).apply { orientation = LinearLayout.VERTICAL; setPadding(px(20), px(40), px(20), px(20)) }
        val switch = GlassChoice(c).apply { set("Auto", "Full", "Frosted", "Off"); choose(3) }
        val card = GlassLayout(c)
        sheet.addView(switch, LinearLayout.LayoutParams(MATCH, px(54)))
        sheet.addView(card, LinearLayout.LayoutParams(MATCH, px(60)).apply { topMargin = px(20) })
        phone.show(desk)
        phone.picture("glass-in-glass")
        assertEquals("the sheet, the switch and the card", listOf(GlassBody.DEEP, GlassBody.WELL, GlassBody.TILE), listOf(sheet, switch, card).map { (it as GlassPiece).glass.paint.body })
        assertEquals("no shadows on the sheet", listOf(0f, 0f), listOf(switch.elevation, card.elevation))
        // Over other apps there is no backdrop at all.
        val cover = Desk(c)
        cover.removeView(cover.backdrop)
        val window = cover.glass(Cut.PANEL, 14, 300, 383, 120).apply { glass.body = GlassBody.COVER }
        val inner = GlassChoice(c).apply { set("Talk", "Just do it"); choose(0) }
        window.addView(inner, LinearLayout.LayoutParams(MATCH, px(54)))
        phone.close(); phone.show(cover); phone.shot()
        assertEquals(GlassBody.COVER to GlassBody.WELL, window.glass.paint.body to inner.glass.paint.body)
    }

    @Test fun noSizeOrPlaceBreaksIt() {
        val desk = Desk(c, Color.WHITE)
        val nothing = desk.glass(Cut.BAR, 20, 20, 0, 0)
        val flat = desk.glass(Cut.PANEL, 20, 20, 300, 0)
        val trimmed = desk.glass(Cut.CHIP, 20, 40, 200, 30).apply { glass.trim = px(15) }
        val dot = GlassLayout(c).also { desk.addView(it, FrameLayout.LayoutParams(1, 1)) }
        val low = desk.glass(Cut.SHEET, 20, 80, 300, 9)
        val half = desk.glass(Cut.PANEL, -150, 120, 300, 120)
        val gone = desk.glass(Cut.PANEL, 900, 120, 300, 120)
        val tower = desk.glass(Cut.PANEL, 380, 0, 20, 12000)
        val hidden = desk.glass(Cut.BAR, 20, 260, 300, 60).apply { visibility = View.INVISIBLE }
        val within = GlassLayout(c).also { desk.backdrop.addView(it, FrameLayout.LayoutParams(px(200), px(60)).apply { topMargin = px(400) }) }
        val lone = FrameLayout(c)
        val foreign = desk.glass(Cut.BAR, 20, 500, 300, 60).apply { glass.backdrop = GlassBackdrop(c) } // one that is in no window
        phone.show(FrameLayout(c).apply { addView(desk); addView(lone, FrameLayout.LayoutParams(px(100), px(50)).apply { topMargin = px(600) }) })
        phone.picture("glass-odd-places")
        for ((v, body) in listOf(low to GlassBody.DEEP, half to GlassBody.DEEP, tower to GlassBody.SOLID, foreign to GlassBody.SOLID, within to GlassBody.TILE))
            assertEquals("${v.width} by ${v.height} at ${v.place().toShortString()}", body, v.glass.paint.body)
        assertEquals("only what floats throws a shadow", listOf(0f, 0f, half.glass.cut.lift * phone.app.resources.displayMetrics.density), listOf(within, foreign, half).map { it.elevation })
        // The same ones grow, shrink and come back.
        for (v in listOf(nothing, flat, trimmed, dot, low, gone, hidden)) { v.layoutParams.width = px(200); v.layoutParams.height = px(50); v.visibility = View.VISIBLE; v.requestLayout() }
        phone.rest(); phone.shot()
        for (v in listOf(nothing, flat, dot, low, hidden)) assertTrue("glass now: ${v.glass.paint.body}", v.glass.paint.body == GlassBody.CLEAR || v.glass.paint.body == GlassBody.DEEP)
        for (v in listOf(nothing, flat, tower)) { v.layoutParams.width = 0; v.layoutParams.height = 0; v.requestLayout() }
        phone.rest(); phone.shot()
    }

    @Test fun theGlassGoesOnBeyondTheEdgeOfTheScreen() {
        val desk = Desk(c)
        val v = desk.glass(Cut.PANEL, -100, 300, 300, 160)
        phone.show(desk)
        Glass.choose(phone.app, "frosted")
        val b = phone.shot()
        val here = (0..3).map { light(b, it, v.place().centerY()) }.average()
        val inside = (px(20)..px(22)).map { light(b, it, v.place().centerY()) }.average()
        assertTrue("$here at the edge of the screen, $inside beside it", abs(here - inside) < 6)
    }

    @Test fun whatFloatsHigherCoversTheOther() {
        for (first in listOf(true, false)) {
            val desk = Desk(c, Color.BLACK)
            fun bar() = desk.glass(Cut.BAR, 40, 300, 300, 100).apply { glass.tint(Color.GREEN, false) }
            if (first) bar()
            desk.glass(Cut.SHEET, 60, 320, 260, 60).glass.tint(Color.RED, false)
            if (!first) bar()
            phone.show(desk)
            val p = phone.shot().getPixel(px(190), px(350))
            assertTrue("the sheet is on top, put there ${if (first) "after" else "before"} the bar", Color.red(p) > Color.green(p) + 20)
            phone.close()
        }
    }

    @Test fun aPictureInSoftwareIsSolidAndHarmless() {
        val page = GlassPage(c)
        phone.show(page)
        val screen = phone.shot()
        val made = Glass.made
        val soft = Bitmap.createBitmap(page.width, page.height, Bitmap.Config.ARGB_8888)
        page.draw(Canvas(soft))
        assertEquals("no effects without a graphics chip", made, Glass.made)
        assertEquals(255, Color.alpha(soft.getPixel(page.panel.place().centerX(), page.panel.place().top + px(20))))
        assertEquals("the screen shows glass as before", 0, apart(screen, phone.shot(), page.place()))
        // And one that was never on any screen.
        val lone = GlassLayout(c)
        lone.measure(View.MeasureSpec.makeMeasureSpec(300, View.MeasureSpec.EXACTLY), View.MeasureSpec.makeMeasureSpec(120, View.MeasureSpec.EXACTLY))
        lone.layout(0, 0, 300, 120)
        lone.draw(Canvas(soft.apply { eraseColor(0) }))
        assertEquals(255, Color.alpha(soft.getPixel(150, 60)))
        assertEquals("outside its corner there is nothing", 0, Color.alpha(soft.getPixel(1, 1)))
    }

    @Test fun turningThePhoneNeedsNoNewScreen() {
        val page = GlassPage(c)
        val host = FrameLayout(c)
        host.addView(page)
        phone.show(host)
        phone.shot()
        page.layoutParams = FrameLayout.LayoutParams(px(400), px(500))
        phone.rest()
        val turned = phone.shot()
        host.removeView(page)
        host.addView(GlassPage(c), FrameLayout.LayoutParams(px(400), px(500)))
        phone.rest()
        assertEquals("pixels that differ from a page that always had this size", 0, apart(turned, phone.shot(), Rect(0, 0, host.width, host.height)))
    }

    @Test fun theWallStandsStillWhenTheKeyboardOpens() {
        val desk = Desk(c)
        phone.show(desk)
        val before = phone.shot()
        desk.backdrop.layoutParams = desk.backdrop.layoutParams.apply { height = px(500) }
        phone.rest()
        assertEquals("pixels of the wall that moved", 0, apart(before, phone.shot(), Rect(0, 0, desk.width, px(500))))
    }

    // ---------- Coming and going ----------

    @Test fun itComesBackAsItWas() {
        val page = GlassPage(c)
        phone.show(page)
        val before = phone.shot()
        // While an app isn't seen Android's renderer throws every drawing away. The one on this computer doesn't, so this does.
        fun forget(what: Any, kind: Class<*>, name: String) = (kind.getDeclaredField(name).apply { isAccessible = true }.get(what) as RenderNode).discardDisplayList()
        for (v in page.rootView.all()) forget(v, View::class.java, "mRenderNode")
        for (v in page.pieces) for (n in listOf("lens", "slab")) forget((v as GlassPiece).glass, GlassPane::class.java, n)
        page.backdrop.node.discardDisplayList()
        assertTrue("everything is forgotten", !page.backdrop.ready)
        assertEquals("pixels that differ", 0, apart(before, phone.shot(), page.place()))
        assertEquals("all of them glass", emptyList<View>(), page.pieces.filter { (it as GlassPiece).glass.paint.body == GlassBody.SOLID })
    }

    @Test fun aScreenThatOpensAgainGetsItsWallBack() {
        fun open() = GlassPage(c).also { phone.show(it) }.let { page -> phone.shot().also { phone.close(); page.removeAllViews() } }
        val first = open()
        val painted = Glass.walls
        assertEquals("the same picture", 0, apart(first, open(), Rect(0, 0, first.width, first.height)))
        assertEquals("walls painted for it", painted, Glass.walls)
        phone.look(false)
        val day = open()
        assertTrue("Day has another one", Glass.walls > painted && apart(first, day, Rect(0, 0, first.width, first.height), 60) > first.width * first.height / 2)
    }

    @Test fun nothingIsLeftBehind() {
        fun judges() = Thread.getAllStackTraces().keys.count { it.name == "glass-pace" && it.isAlive }
        fun ears() = shadowOf(phone.app).registeredReceivers.count { it.intentFilter.hasAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED) }
        phone.until("the judges of the tests before to leave") { judges() == 0 }
        val quiet = ears()
        lateinit var page: GlassPage
        val host = FrameLayout(c)
        val activity = phone.show(host)
        page = GlassPage(ContextThemeWrapper(activity, R.style.Theme_GhostConnector))
        host.addView(page)
        phone.rest()
        assertEquals("the backdrop and its pieces", 1 + page.pieces.size, Glass.onScreen.size)
        assertEquals("one judge and one listener", 1 to quiet + 1, judges() to ears())
        page.tabs.choose(2); page.running.glass.tint(Color.BLUE); page.tabs.glass.gives = true
        phone.shot()
        (page.parent as ViewGroup).removeView(page) // in the middle of all that
        assertEquals("still known", emptyList<View>(), Glass.onScreen)
        phone.until("the judge to leave") { judges() == 0 }
        assertEquals(quiet, ears())
        host.addView(page)
        phone.rest(); phone.shot()
        assertEquals("back again", 1 + page.pieces.size, Glass.onScreen.size)
        phone.close()
        assertEquals("still known", emptyList<View>(), Glass.onScreen)
    }

    private companion object { const val MATCH = ViewGroup.LayoutParams.MATCH_PARENT }
}
