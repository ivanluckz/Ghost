package com.ghostprime.connector

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Rect
import android.graphics.RectF
import android.view.View
import android.widget.EditText
import android.widget.TextView
import androidx.core.graphics.ColorUtils
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RuntimeEnvironment
import org.robolectric.shadows.ShadowChoreographer
import kotlin.math.hypot
import kotlin.math.max

/**
 * What floats over other apps, by Night and by Day: a picture of every state over a light app and over a dark one, in app/build/screens as
 * floating-*.png. These windows can't see what is under them, so their words have to be readable over anything: they are measured over plain
 * white and over plain black.
 */
@RunWith(AndroidJUnit4::class)
class FloatingGlassTest {
    @get:Rule val phone = Phone()
    private val app = OtherApp(phone)
    private val where = GhostPet.where

    @Before fun start() { GhostPet.where = { v -> app.place(v).let { intArrayOf(it.left, it.top) } } }
    @After fun end() { GhostPet.where = where }

    /** The card as it is now. */
    private fun card(name: String, least: Double = 4.5) {
        app.look(name)
        assertEquals("$name: hard to read", emptyList<String>(), app.faint(phone.card!!, least))
        inside(phone.card!!)
    }

    private fun aTask() {
        phone.speech()
        val ai = SlowAi()
        phone.ai(ai)
        phone.accessibility()
        phone.otherApp("Trails", "com.trails", "Volcano ridge", "Lake of the two sisters", "Start")
        phone.rest(1000)
        phone.slowly()
        app.look("ghost-idle")
        GhostPet.summon(); phone.rest(900)
        card("card-1-listening")
        phone.says("find a hike near the lake that takes less than four hours and", end = false); phone.rest(400)
        card("card-2-hearing")
        phone.says("Find a hike near the lake that takes less than four hours, and tell me when the last bus goes back", end = true); phone.rest(900)
        ai.turns += Turn("", listOf(use("read_screen"), use("tap", "text" to "Lake of the two sisters"), use("wait", "seconds" to 4)))
        phone.until("the steps") { Engine.steps == 3 }; phone.rest(300)
        app.look("ghost-working")
        phone.ghost!!.finger(60f to 60f); phone.rest(900)
        card("card-3-steps")
        ai.turns += Turn("", listOf(use("request_approval", "action" to "Book 2 seats on the 17:40 bus back", "details" to "Lake shuttle, Saturday 4 July, 9.80 € in all, paid with the card ending in 4411")))
        phone.until("the approval") { Engine.question != null }; phone.rest(900)
        card("card-4-approval")
        Engine.resolve(Engine.question!!, true); phone.rest(400)
        ai.turns += Turn("", listOf(use("ask_user", "question" to "What is the password for the Lake shuttle account?")))
        phone.until("the question") { Engine.question != null }; phone.rest(900)
        card("card-5-question")
        Engine.resolve(Engine.question!!, "x"); phone.rest(400)
        ai.turns += Turn("The Lake of the two sisters loop fits: 7.4 km, 3 h 10 min, 412 m up. The last bus back leaves at 17:40 from the old gate, so start before 13:30.\n\nI booked 2 seats on it.", emptyList())
        phone.until("the end") { !Engine.running }; phone.rest(500)
        card("card-6-answer")
    }

    @Test fun aTaskByNight() = aTask()
    @Test fun aTaskByDay() { phone.look(night = false); aTask() }

    /** The phone on its side: little height, so that the card has another layout. */
    private fun onItsSide() {
        val ai = SlowAi()
        phone.ai(ai)
        phone.accessibility()
        phone.turn(side = true)
        phone.slowly()
        Engine.submit("Find a hike near the lake that takes less than four hours")
        ai.turns += Turn("", listOf(use("request_approval", "action" to "Book 2 seats on the 17:40 bus back", "details" to "Lake shuttle, Saturday 4 July, 9.80 € in all, paid with the card ending in 4411")))
        phone.until("the approval") { Engine.question != null }; phone.rest(900)
        card("side-approval")
        // The same card upright: its buttons are laid out again.
        phone.turn(side = false); phone.rest(700)
        card("side-approval-upright")
    }

    @Test fun onItsSideByNight() = onItsSide()
    @Test fun onItsSideByDay() { phone.look(night = false); onItsSide() }

    /** On a phone in Arabic everything is the other way round: what ends at the right here ends at the left there, and an icon stands to the right of its word. */
    @Test fun fromRightToLeft() {
        RuntimeEnvironment.setQualifiers("+ar-ldrtl")
        val ai = SlowAi()
        phone.ai(ai)
        phone.speech()
        phone.accessibility()
        phone.rest(700); phone.slowly()
        Engine.submit("Find a hike near the lake")
        ai.turns += Turn("", listOf(use("request_approval", "action" to "Book 2 seats on the 17:40 bus back", "details" to "Lake shuttle, Saturday 4 July, 9.80 € in all")))
        phone.until("the approval") { Engine.question != null }; phone.rest(900)
        card("rtl-approval")
        val c = phone.card!!
        for (what in listOf("Close", "Stop", "Open the app")) assertTrue("$what is on the left", c.button(what).place().centerX() < c.width / 4)
        assertTrue("Talk is on the right", c.button("Talk").place().centerX() > c.width / 2)
        // The tick and its word together are in the middle of the button, the tick on the right.
        val yes = c.button("Approve").place().apply { app.place(c).let { offset(it.left, it.top) } }
        val b = app.flat(Color.BLACK, c)
        val white = (yes.left + yes.width() / 6..yes.right - yes.width() / 6).filter { x -> (yes.centerY() - yes.height() / 6..yes.centerY() + yes.height() / 6).any { y -> ColorUtils.calculateLuminance(b.getPixel(x, y)) > .7 } }
        assertEquals("in the middle", yes.exactCenterX(), (white.first() + white.last()) / 2f, Gp.dp(phone.app, 3f))
        assertTrue("the tick is on the right", white.zipWithNext().maxBy { (a, z) -> z - a }.first > yes.centerX())

        Engine.resolve(Engine.question!!, true); phone.rest(400)
        ai.turns += Turn("Booked.", emptyList()); phone.until("the end") { !Engine.running }; phone.rest(500)
        card("rtl-answer")
        c.button("Draw on the screen").performClick(); phone.rest(700)
        val pen = phone.pen!!
        pen.finger(200f to 700f, 600f to 900f)
        app.look("rtl-pen")
        inside(pen)
        assertTrue("Ask is at the end", pen.button("Ask").place().centerX() < pen.width / 3)
        pen.button("Ask").performClick(); phone.until("the card") { phone.card != null }; phone.rest(900)
        card("rtl-chips")
    }

    @Test fun onASmallPhoneWithBigLetters() { RuntimeEnvironment.setQualifiers("+w320dp-h568dp"); bigLetters("small", 1.5f) }
    @Test fun withTheBiggestLetters() = bigLetters("big", 2f)

    /** Everything still fits and can be tapped. */
    private fun bigLetters(name: String, size: Float) {
        RuntimeEnvironment.setFontScale(size)
        phone.speech()
        val ai = SlowAi()
        phone.ai(ai)
        phone.accessibility()
        phone.rest(700); phone.slowly()
        GhostPet.summon(); phone.rest(900)
        val least = if (size < 2) 4.5 else 3.0 // what WCAG AA asks for letters this big
        card("$name-listening", least)
        val box = phone.card!!.all().filterIsInstance<EditText>().first()
        assertTrue("\"${box.hint}\" fits into the box", box.paint.measureText(box.hint.toString()) <= box.width - box.paddingLeft - box.paddingRight)
        phone.says("Find a hike near the lake", end = true); phone.rest(700)
        ai.turns += Turn("", listOf(use("request_approval", "action" to "Book 2 seats on the 17:40 bus back", "details" to "Lake shuttle, Saturday 4 July, 9.80 € in all")))
        phone.until("the approval") { Engine.question != null }; phone.rest(900)
        card("$name-approval", least)
        Engine.resolve(Engine.question!!, true); phone.rest(400)
        ai.turns += Turn("Booked.", emptyList()); phone.until("the end") { !Engine.running }; phone.rest(500)
        phone.card!!.button("Draw on the screen").performClick(); phone.rest(700)
        val pen = phone.pen!!
        pen.finger(200f to 700f, 600f to 900f)
        app.look("$name-pen")
        inside(pen)
        pen.button("Ask").performClick(); phone.until("the card") { phone.card != null }; phone.rest(900)
        card("$name-chips", least)
        phone.card!!.button("Close").performClick(); phone.rest(900)
    }

    /** All that can be tapped is wholly on it. */
    private fun inside(w: View) {
        val all = Rect(0, 0, w.width, w.height)
        for (v in w.all().filter { it.isShown && it.isClickable }) assertTrue("${v.contentDescription ?: (v as? TextView)?.text} at ${v.place().toShortString()} of ${all.toShortString()}", Rect().let { v.getGlobalVisibleRect(it) && it == v.place() } && all.contains(v.place()))
        assertEquals(emptyList<String>(), w.cut())
    }

    /** How it comes out of the ghost and goes back into it: four moments of each. */
    @Test fun theCardPoursOutOfTheGhost() {
        phone.accessibility(); phone.rest(1000)
        phone.slowly()
        GhostPet.summon(); phone.rest(32)
        for (i in 1..4) { phone.rest(80); app.look("pour-out-$i") }
        phone.rest(900)
        phone.card!!.button("Close").performClick()
        for (i in 1..4) { phone.rest(64); app.look("pour-back-$i") }
    }

    /** On its way no bit of the glass hangs in the air, wherever the ghost sits: there is one body, or the two halves of the card. A neck reaches from the ghost to it or isn't there. */
    @Test fun nothingComesLooseWhileItPours() {
        val panel = RectF(26f, 1700f, 1052f, 2130f); val composer = RectF(26f, 2151f, 1052f, 2302f)
        val glass = Liquid(phone.app)
        val b = Bitmap.createBitmap(270, 585, Bitmap.Config.ARGB_8888) // a quarter as wide as the phone
        val dots = IntArray(b.width * b.height); val piece = IntArray(dots.size)
        fun there(i: Int) = i in dots.indices && Color.alpha(dots[i]) > 12
        for (x in listOf(75f, 1003f)) for (y in listOf(160f, 900f, 1200f, 1500f, 1619f, 1900f)) for (opens in listOf(true, false)) {
            val p = Pour({ RectF(x - 68, y - 68, x + 68, y + 68) }, panel, composer, 68f, opens)
            for (ms in 0..p.ms step 16) {
                b.eraseColor(0)
                p.draw(Canvas(b).apply { scale(.25f, .25f) }, glass, 1000 + ms)
                b.getPixels(dots, 0, b.width, 0, 0, b.width, b.height)
                var big = 0; val small = ArrayList<String>()
                for (first in dots.indices) if (there(first)) {
                    var size = 1; var i = 0; var far = 0f
                    piece[0] = first; dots[first] = 0
                    while (i < size) {
                        val at = piece[i++]
                        far = max(far, hypot(at % b.width * 4 - x, at / b.width * 4 - y) - 68)
                        for (row in -b.width..b.width step b.width) for (n in at + row - 1..at + row + 1) if (there(n)) { dots[n] = 0; piece[size++] = n }
                    }
                    // What peeps out right at the ghost's rim is the beginning or the end of the body.
                    if (size > 800) big++ else if (far > 12) small += "$size dots at ${first % b.width * 4}, ${first / b.width * 4}"
                }
                assertTrue("${if (opens) "out" else "back"} after $ms ms, the ghost at $x, $y: $big big ones and $small", small.size == 0 || big == 0 && small.size == 1)
            }
        }
    }

    /** The ghost by itself in all its moods. The ones where it sits at the edge hang on to it. */
    @Test fun theGhost() {
        phone.accessibility(); phone.rest(1000)
        for (night in listOf(true, false)) {
            phone.look(night)
            phone.slowly()
            for (m in Overlay.Mood.entries) {
                Overlay.show("run", m); Overlay.level(if (m == Overlay.Mood.LISTENING) 1f else 0f); phone.rest(900)
                app.look("ghost-${m.name.lowercase()}", listOf(phone.ghost!!))
            }
            Overlay.clear("run"); phone.rest(900)
            // A task that is over: green when it went well, and red when it didn't.
            Engine.instant = true
            var well = true
            phone.ai(object : Provider by FakeAi() { override fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit) = if (well) Turn("Done.", emptyList()) else error("No connection") })
            for (name in listOf("done", "failed")) {
                well = name == "done"
                Engine.submit("Turn the light off")
                phone.until("the end") { !Engine.running }; phone.rest(400)
                app.look("ghost-$name", listOf(phone.ghost!!))
                val drop = phone.ghost!!.all().filterIsInstance<GhostDrop>().first()
                val rim = app.place(phone.ghost!!).let { app.flat(Color.BLACK, phone.ghost!!).getPixel(it.left + drop.ball().left.toInt(), it.top + drop.height / 2) }
                assertEquals("$name: ${Integer.toHexString(rim)}", well, Color.green(rim) > Color.red(rim))
                phone.card?.button("Close")?.performClick(); phone.rest(2000)
            }
            phone.rest(16_000)
            app.look("ghost-dozing", listOf(phone.ghost!!))
            ShadowChoreographer.setPaused(false)
        }
    }
}
