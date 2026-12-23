package com.ghostprime.connector

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.RectF
import android.os.Looper
import android.os.PowerManager
import android.view.View
import android.view.ViewTreeObserver
import android.view.WindowManager
import androidx.core.graphics.ColorUtils
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.ShadowChoreographer
import java.time.Duration
import kotlin.math.abs

/** The frame of light, the captions and Ghost's drawings: how they look, that they stay out of the way, and what they cost. */
@RunWith(AndroidJUnit4::class)
class OverlayTest {
    @get:Rule val phone = Phone()
    private val app = OtherApp(phone)

    private val where = GhostPet.where

    @Before fun start() {
        GhostPet.where = { v -> app.place(v).let { intArrayOf(it.left, it.top) } }
        phone.accessibility()
    }
    @After fun end() { GhostPet.where = where; Glass.canShade = null }

    private val words = mapOf(Overlay.Mood.WAITING to "Ghost-Prime needs you", Overlay.Mood.LISTENING to "find a hike near the lake", Overlay.Mood.TALKING to "I booked 2 seats on it.", Overlay.Mood.WORKING to "Tapping \"Best season\"")

    private fun everyMood(name: String) {
        phone.slowly()
        for (m in Overlay.Mood.entries) {
            Overlay.show("run", m, words.getValue(m)); Overlay.level(if (m == Overlay.Mood.LISTENING) .8f else 0f)
            phone.rest(1000)
            app.look("$name-${m.name.lowercase()}")
            caption()
        }
        Overlay.clear("run"); phone.rest(600)
        assertNull("no window while nothing shows", phone.frame)
    }

    /** What is behind the caption's words, over white and over black: the bands of its glass right above and below them. */
    private fun caption() {
        val f = phone.frame!!
        val (white, black) = listOf(Color.WHITE, Color.BLACK).map { app.flat(it, f) }
        fun glass(x: Int, y: Int) = abs(lum(white, x, y) - lum(black, x, y)) < .25
        val x = f.width / 2
        val top = (40..500).first { glass(x, it) }
        val end = (top..500).first { !glass(x, it) }
        val left = (x downTo 0).first { !glass(it, (top + end) / 2) }
        fun dp(v: Int) = Gp.px(phone.app, v)
        assertTrue("as high as a caption: $top to $end", end - top in dp(30)..dp(38))
        val ink = phone.app.getColor(R.color.gp_text_1)
        for (b in listOf(white, black)) for (y in (top + dp(4)..top + dp(9)) + (end - dp(7)..end - dp(4))) for (px in left + dp(24)..2 * x - left - dp(16) step 3) {
            val c = ColorUtils.calculateContrast(ink, b.getPixel(px, y))
            assertTrue("%.2f to 1 at $px, $y".format(c), c >= 4.5)
        }
    }
    private fun lum(b: Bitmap, x: Int, y: Int) = ColorUtils.calculateLuminance(b.getPixel(x, y))

    @Test fun theFrameByNight() = everyMood("frame")
    @Test fun theFrameByDay() { phone.look(night = false); everyMood("frame") }

    /** Android 11 and 12 have no shaders, and some graphics chips refuse them. */
    @Test fun theFrameWithoutShaders() { Glass.canShade = false; everyMood("frame-lines") }

    /** Android 11 and 12, where the tests can't take a picture of these windows: drawn without the graphics chip, so it is the frame of lines. What
     *  has to work there is that nothing asks for a class or a method that came later. */
    @Config(sdk = [30, 31])
    @Test fun onOlderPhones() {
        fun draw(w: View) = Bitmap.createBitmap(w.width, w.height, Bitmap.Config.ARGB_8888).also { w.draw(Canvas(it)) }
        phone.slowly()
        for (m in Overlay.Mood.entries) {
            Overlay.show("run", m, words.getValue(m)); phone.rest(700)
            val b = draw(phone.frame!!)
            for ((x, y) in listOf(2 to b.height / 2, b.width - 3 to b.height / 2, b.width / 2 to 2, b.width / 2 to b.height - 3)) assertTrue("$m: light at $x, $y", Color.alpha(b.getPixel(x, y)) > 100)
            assertEquals("$m: and none in the middle", 0, b.getPixel(b.width / 2, b.height / 2))
            assertTrue("$m: the ghost", Color.alpha(draw(phone.ghost!!).run { getPixel(width / 2, height / 2) }) > 250)
        }
        Overlay.draw(Mark(Mark.circle(RectF(300f, 780f, 520f, 850f)), "This one", 410f, 930f, Mark.COLORS.getValue("red")))
        Overlay.ripple(700f, 1500f); phone.rest(200)
        GhostPet.summon(); phone.rest(32)
        repeat(8) { phone.rest(48); draw(phone.frame!!) }
        phone.rest(600)
        assertTrue("the card", Color.alpha(draw(phone.card!!).run { getPixel(width / 2, height - Gp.px(phone.app, 30)) }) > 240)
        phone.card!!.button("Draw on the screen").performClick(); phone.rest(600)
        val pen = phone.pen!!
        pen.finger(100f to 300f, 500f to 310f, 900f to 300f)
        assertEquals(Mark.COLORS.getValue("red"), draw(pen).getPixel(500, 310))
        pen.button("Close").performClick(); phone.rest(300)
        assertNull(phone.pen)
    }

    @Test fun itsDrawings() {
        for (night in listOf(true, false)) {
            phone.look(night)
            phone.slowly()
            Overlay.show("run", Overlay.Mood.WORKING, "Showing you where to tap")
            Overlay.draw(Mark(Mark.circle(RectF(47f, 780f, 355f, 840f)), "This one", 201f, 930f, Mark.COLORS.getValue("red")))
            Overlay.draw(Mark(Mark.arrow(RectF(800f, 1420f, 1000f, 1500f), 2338f), "Then start", 850f, 1100f, Mark.COLORS.getValue("yellow")))
            Overlay.draw(Mark(Mark.box(RectF(47f, 2014f, 335f, 2078f)), "", 0f, 0f, Mark.COLORS.getValue("green")))
            Overlay.draw(Mark(Mark.underline(RectF(47f, 1460f, 500f, 1498f)), "", 0f, 0f, Mark.COLORS.getValue("blue")))
            phone.rest(1000)
            Overlay.ripple(700f, 1740f); phone.rest(180)
            app.look("drawings")
            Overlay.wipe(); Overlay.clear("run"); phone.rest(900)
            ShadowChoreographer.setPaused(false)
        }
    }

    @Test fun itNeverTakesATouchAndTheAgentDoesNotReadIt() {
        Overlay.show("run", Overlay.Mood.WORKING, "On it"); phone.rest()
        val f = phone.frame!!
        val flags = (f.layoutParams as WindowManager.LayoutParams).flags
        for (flag in listOf(WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE)) assertTrue(flags and flag != 0)
        assertEquals(View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS, f.importantForAccessibility)
    }

    // ---------- What it costs ----------

    /** How many pictures a second each window asks for, on average over [ms], on a screen that could show 120. */
    private fun rates(ms: Long): Map<String, Float> {
        ShadowChoreographer.setFrameDelay(Duration.ofNanos(8_333_333))
        val count = phone.windows.associateWith { 0 }.toMutableMap()
        val ends = count.keys.map { w ->
            val pixel = Canvas(Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)).apply { scale(1f / w.width, 1f / w.height) }
            w.draw(pixel) // a view tells that it has changed once, until it was drawn again
            val asked = ViewTreeObserver.OnPreDrawListener { count[w] = count[w]!! + 1; w.draw(pixel); true }
            w.viewTreeObserver.addOnPreDrawListener(asked)
            fun() { w.viewTreeObserver.removeOnPreDrawListener(asked) }
        }
        val main = shadowOf(Looper.getMainLooper())
        repeat((ms * 120 / 1000).toInt()) { main.idleFor(Duration.ofNanos(8_333_333)); main.idle() }
        for (end in ends) end()
        return count.mapKeys { it.key.javaClass.simpleName }.mapValues { it.value * 1000f / ms }
    }

    @Test fun thirtyPicturesASecondAtMost() {
        phone.ai(SlowAi())
        phone.slowly()
        for (m in Overlay.Mood.entries) {
            Overlay.show("run", m, words.getValue(m)); phone.rest(1000)
            val r = rates(2000)
            assertEquals("$m: the frame and the ghost", 2, r.size)
            for ((w, n) in r) assertTrue("$m: $w wants $n pictures a second", n in 20f..31f)
        }
        Overlay.clear("run"); phone.rest(1000)
        for ((w, n) in rates(2000)) assertTrue("idle: $w wants $n pictures a second", n <= 31f)
        phone.rest(14_000)
        assertEquals("nothing while the ghost dozes", emptyList<Any>(), Beat.all)
        for ((w, n) in rates(1000)) assertEquals("dozing: $w", 0f, n)

        GhostPet.summon(); phone.rest(1000)
        val card = phone.card as PetCard
        card.user("Turn the light off"); card.step(1, "Opening the settings"); phone.rest(1000)
        assertTrue("the wheel turns", rates(2000).getValue("PetCard") in 20f..31f)
        card.stepDone(1, true, null); phone.rest(1000)
        assertEquals("and no longer than the step takes", 0f, rates(1000)["PetCard"])
    }

    @Test fun nothingMovesWhenAnimationsAreOff() {
        phone.slowly()
        Overlay.show("run", Overlay.Mood.WORKING, "On it"); phone.rest(600)
        assertEquals("the frame and the ghost", 2, Beat.all.size)
        phone.animations(false); phone.rest(100) // switched off while they move
        assertEquals(emptyList<Any>(), Beat.all)
        Overlay.clear("run"); phone.rest(300)
        assertNull(phone.frame)
        Overlay.show("run", Overlay.Mood.WORKING, "On it"); phone.rest(300)
        assertEquals(emptyList<Any>(), Beat.all)
        for ((w, n) in rates(2000)) assertEquals(w, 0f, n)
        app.look("frame-still")
        val b = app.flat(Color.BLACK, phone.frame!!)
        val sides = listOf(b.getPixel(4, b.height / 2), b.getPixel(b.width - 5, b.height / 2), b.getPixel(b.width / 2, 4), b.getPixel(b.width / 2, b.height - 5))
        for (c in sides) assertTrue("the frame is there: ${Integer.toHexString(c)}", Color.red(c) > 90)
        Overlay.clear("run"); phone.rest(300)
        assertNull(phone.frame)
    }

    /** Off as on a phone that goes on showing the time: its views are told nothing. */
    private fun screen(on: Boolean) { shadowOf(phone.app.getSystemService(PowerManager::class.java)).turnScreenOn(on); phone.rest(100) }

    @Test fun nothingMovesInTheDarkOrWithoutAWindow() {
        phone.ai(FakeAi(Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.otherApp("Trails", "com.trails", "Start")
        phone.slowly()
        Engine.submit("Send it")
        phone.until("the approval") { Engine.question != null }; phone.rest(2500) // until the card's scroll bar has faded as well
        assertEquals("the frame, the ghost and the card's rim", 3, Beat.all.size)
        fun move() = rates(1000).let { r -> assertTrue("all three move: $r", listOf("OverlayView", "FrameLayout", "PetCard").all { r.getValue(it) in 20f..31f }) }
        move()
        screen(on = false)
        for ((w, n) in rates(3000)) assertEquals("$w while the screen is off", 0f, n)
        screen(on = true)
        move()

        Engine.stopAll(); phone.until("the end") { !Engine.running }
        phone.rest(1000)
        assertNull("the frame has gone", phone.frame)
        Prefs.savePet(phone.app, false); GhostPet.refresh(); phone.rest(1000)
        assertNull("the ghost has gone", phone.ghost)
        assertEquals("and with them all that moved", 0, Beat.all.size)
        assertTrue("nobody asks about the screen any more", shadowOf(phone.app).registeredReceivers.none { it.broadcastReceiver === Screen })
    }

    /** Night and Day change while the screen is off, and so may what Ghost is doing. No animation waits for the light, to come out of nowhere then. */
    @Test fun whatHappensInTheDarkIsDoneWhenTheScreenComesOn() {
        phone.ai(FakeAi(Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.otherApp("Trails", "com.trails", "Start")
        phone.slowly()
        screen(on = false)
        val old = phone.ghost
        phone.look(night = false); phone.slowly()
        assertTrue("made again", phone.ghost != null && phone.ghost !== old)
        for ((w, n) in rates(2000)) assertEquals("the new $w", 0f, n)

        /** Whether glass is on its way between the ghost and the card in the next half second. */
        fun flows() = (1..10).any {
            phone.rest(48)
            val b = app.flat(Color.BLACK, phone.frame!!)
            (b.width / 4..b.width * 3 / 4 step 4).any { x -> b.getPixel(x, b.height - Gp.px(phone.app, 200)) != Color.BLACK }
        }
        Engine.submit("Send it")
        phone.until("the approval") { Engine.question != null }; phone.rest(1000)
        assertEquals("the card is there", 1f, phone.card!!.alpha)
        screen(on = true)
        assertTrue("and nothing pours out for it now", !flows())
        phone.rest(1000)
        assertTrue("the light goes on", rates(1000).getValue("OverlayView") > 20)

        screen(on = false)
        phone.card!!.button("Close").performClick(); phone.rest(300)
        assertNull(phone.card)
        screen(on = true)
        assertTrue("nor back", !flows())
        phone.ghost!!.finger(20f to 60f); phone.rest(60)
        assertTrue("it does when you open it then", flows())
        Engine.stopAll(); phone.until("the end") { !Engine.running }
    }

    /** Its windows go with it, and nothing of them goes on. */
    @Test fun nothingIsLeftWhenAccessibilityIsSwitchedOff() {
        phone.ai(FakeAi(Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.otherApp("Trails", "com.trails", "Start")
        Engine.submit("Send it")
        phone.until("the approval") { Engine.question != null }; phone.rest(1000)
        val (frame, on) = phone.frame!! to Beat.all.size
        assertEquals(3, on)
        phone.service.onDestroy(); phone.rest(100)
        assertEquals(listOf<View?>(null, null, null), listOf(phone.frame, phone.ghost, phone.card))
        assertEquals("nothing goes on for a window that isn't there", 0, Beat.all.size)

        phone.accessibility(); phone.rest(1000)
        assertTrue("on again, with what still goes on", phone.frame.let { it != null && it !== frame })
        assertNotNull(phone.ghost)
        Engine.stopAll(); phone.until("the end") { !Engine.running }
    }

    @Test fun drawingsGoByThemselves() {
        assertTrue(Overlay.draw(Mark(Mark.box(RectF(60f, 960f, 600f, 1060f)), "Here", 300f, 1100f, Color.RED)))
        phone.slowly()
        phone.rest(3000)
        assertNotNull(phone.frame)
        assertEquals("a finished drawing stands still", 0f, rates(2000)["OverlayView"])
        phone.rest(11_000)
        assertNull("after 12 seconds it has faded, and its window with it", phone.frame)
    }
}
