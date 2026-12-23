package com.ghostprime.connector

import android.graphics.Rect
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.EditText
import android.widget.TextView
import android.window.OnBackInvokedCallback
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

// The ghost over other apps, and its card: two windows of the accessibility service, with the app itself closed.
@RunWith(AndroidJUnit4::class)
class FloatingGhostTest {
    @get:Rule val phone = Phone()

    private val app = OtherApp(phone)
    private val where = GhostPet.where
    private val card get() = phone.card
    private val ghost get() = phone.ghost
    private fun View.title() = all().filterIsInstance<TextView>().first { it.text == "Ghost-Prime" }

    @Before fun switchOn() {
        GhostPet.where = { v -> app.place(v).let { intArrayOf(it.left, it.top) } }
        phone.accessibility()
        assertNotNull("the ghost", ghost)
    }

    @After fun end() { GhostPet.where = where }

    private fun open(): View {
        GhostPet.summon()
        phone.rest()
        return card!!
    }

    @Test fun picture() {
        phone.picture("ghost-card-night", open())
        assertEquals(emptyList<String>(), card!!.cut())
        phone.look(night = false)
        back(card!!)
        phone.picture("ghost-card-day", open())
    }

    /** The Back gesture since Android 16: the window is asked for its callback, no key is pressed. */
    private fun back(window: View) {
        val asked = window.findOnBackInvokedDispatcher()!!
        val answer = asked.javaClass.getMethod("getTopCallback").apply { isAccessible = true }.invoke(asked) as OnBackInvokedCallback?
        assertNotNull("somebody who takes Back", answer)
        answer!!.onBackInvoked()
        phone.rest()
    }

    @Test fun backClosesTheCard() {
        back(open())
        assertNull(card)
        assertNotNull(ghost)
        back(open()) // the second time as well: the callback belongs to the card's window, and that is a new one
        assertNull(card)
    }

    @Config(sdk = [30])
    @Test fun onOlderPhonesTheBackKeyClosesTheCard() {
        val c = open()
        for (what in listOf(KeyEvent.ACTION_DOWN, KeyEvent.ACTION_UP)) c.dispatchKeyEvent(KeyEvent(what, KeyEvent.KEYCODE_BACK))
        phone.rest()
        assertNull(card)
    }

    /** It fades while its glass runs back into the ghost. The next time it has to be there in full, animations or not. */
    @Test fun itComesInFullWhenAnimationsWereSwitchedOff() {
        phone.slowly()
        open()
        card!!.button("Close").performClick(); phone.rest()
        assertNull(card)
        phone.animations(false)
        assertEquals(1f, open().alpha)
    }

    @Test fun aNewLookMakesANewGhost() {
        val before = ghost
        phone.look(night = false)
        assertNotSame(before, ghost)
        assertEquals(phone.app.getColor(R.color.gp_text_1), open().title().currentTextColor)
    }

    @Test fun anOpenCardKeepsWhatYouWereDoing() {
        val before = open()
        val box = before.all().filterIsInstance<EditText>().first()
        box.setText("half a sentence")
        phone.look(night = false)
        assertSame("the card is not replaced while it is open", before, card)
        back(before)
        assertEquals("nor the words you had typed", "half a sentence", open().all().filterIsInstance<EditText>().first().text.toString())
        box.setText("")
        back(card!!)
        assertEquals("once it is empty and closed, the new colours come", phone.app.getColor(R.color.gp_text_1), open().title().currentTextColor)
    }

    // ---------- Where it is ----------

    private val screen get() = phone.service.getSystemService(WindowManager::class.java).currentWindowMetrics.bounds
    private fun at(): Rect = app.place(ghost!!)

    /** Puts it there anew: [x] 0 is the left edge and 1 the right one, [y] 0 the top. */
    private fun stands(x: Float, y: Float): Rect {
        Prefs.savePetSpot(phone.app, x, y)
        for (on in listOf(false, true)) { Prefs.savePet(phone.app, on); GhostPet.refresh(); phone.rest(300) }
        return at()
    }

    /** A place low down upright lies far outside of a phone on its side. It used to stay there. */
    @Test fun afterTurningItIsOnTheScreenAgain() {
        for ((x, y) in listOf(0f to 0f, 0f to 1f, 1f to .5f, 1f to 1f)) {
            val before = stands(x, y)
            phone.turn(side = true)
            assertTrue("from $x, $y it went to ${at().toShortString()} on ${screen.toShortString()}", screen.contains(at()))
            assertEquals("at the same edge", x == 0f, at().left == 0)
            assertEquals(x == 1f, at().right == screen.right)
            phone.turn(side = false)
            assertEquals("and back where it was", before, at())
        }
    }

    @Test fun letGoItMovesToTheNearestEdge() {
        stands(1f, .5f)
        ghost!!.finger(90f to 90f, -100f to 50f, -500f to -200f, ms = 200)
        phone.rest(900)
        assertEquals("at the left edge", 0, at().left)
        val there = at()
        assertEquals("and it stays there", there, stands(Prefs.petSpot(phone.app).first, Prefs.petSpot(phone.app).second))
        ghost!!.finger(90f to 90f, 300f to 3000f, ms = 200)
        phone.rest(900)
        assertTrue("never lower than the screen: ${at().toShortString()}", screen.contains(at()))
    }

    @Test fun itSitsOnItsCardAndGoesHomeAgain() {
        val home = stands(1f, .95f)
        open(); phone.rest(900)
        val lid = (card as PetCard).lid()
        assertTrue("it is at ${at().toShortString()} and the card at ${lid.toShortString()}", at().bottom - lid.top in 0f..Gp.dp(phone.app, 4f))
        ghost!!.finger(60f to 60f); phone.rest(900)
        assertNull("a tap on it closes the card", card)
        assertEquals(home, at())
        // Where the card doesn't reach it stays where it is.
        val high = stands(1f, .2f)
        open(); phone.rest(900)
        assertEquals(high, at())
    }

    /** On the agent's own thread, right before it taps there. */
    private fun makeWay(x: Int, y: Int) {
        val agent = Thread { GhostPet.makeWay(x.toFloat(), y.toFloat()) }.apply { start() }
        while (agent.isAlive) phone.rest(16)
    }

    @Test fun itStepsAsideForTheAgent() {
        val was = stands(1f, .5f)
        makeWay(200, 700)
        assertEquals("not when that is somewhere else", was, at())
        makeWay(was.centerX(), was.centerY())
        assertFalse(at().contains(was.centerX(), was.centerY()))
        assertTrue(screen.contains(at()))
        open()
        makeWay(200, 700)
        assertNull("its card goes at once, wherever that is", card)
    }

    // ---------- What it leaves to the app underneath ----------

    private val View.flags get() = (layoutParams as WindowManager.LayoutParams).flags

    @Test fun itTakesTheKeyboardOnlyWhileYouTypeAndNoTouchBesideIt() {
        val c = open()
        for (w in listOf(ghost!!, c)) assertTrue("touches beside it go to the app", w.flags and WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL != 0)
        val keyless = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        assertTrue(ghost!!.flags and keyless != 0)
        assertTrue("the app keeps the keyboard", c.flags and keyless != 0)
        val box = c.all().filterIsInstance<EditText>().first()
        box.finger(40f to 40f); phone.rest(300)
        assertEquals("now it is for the card", 0, c.flags and keyless)
        assertTrue(box.isFocused)
        c.finger(-50f to -50f, up = false, what = MotionEvent.ACTION_OUTSIDE); phone.rest(900)
        assertNull("a tap on the app closes it", card)
        assertTrue(open().flags and keyless != 0)
    }

    /** What this window has for a screen reader, or for an agent that reads the screen: all that it can tap, with a name, and all words. */
    private fun offers(v: View): List<String> {
        val own = v.contentDescription ?: (v as? TextView)?.run { text.ifEmpty { hint } }
        val below = if (v is ViewGroup) ArrayList<View>().also { v.addChildrenForAccessibility(it) }.flatMap { offers(it) } else emptyList()
        return listOfNotNull(own?.toString() ?: if (v.isClickable && below.isEmpty()) "no name: ${v.javaClass.simpleName}" else null) + below
    }

    @Test fun whatAScreenReaderFinds() {
        phone.speech(); phone.ai(FakeAi())
        assertEquals(listOf("Ghost-Prime. Tap to talk, hold to draw."), offers(ghost!!))
        val c = open() as PetCard
        assertEquals(listOf("Listening", "Close", "What can I do for you?", "Talk", "Just do it", "Draw on the screen", "Open the app", "Ask Ghost-Prime…", "Speak", "Send"), offers(c))
        c.user("Turn the light off")
        c.step(1, "Reading the screen"); c.step(2, "Tapping \"Light\""); c.step(3, "Tapping \"On\"")
        c.stepDone(1, true, null); c.stepDone(2, false, "The tap didn't go through."); phone.rest()
        assertEquals(listOf("Turn the light off", "Done: Reading the screen", "Failed: Tapping \"Light\"", "The tap didn't go through.", "Running: Tapping \"On\""), offers(c).drop(2).take(5))
        back(c)
        ghost!!.finger(60f to 60f, up = false); phone.rest(700)
        assertEquals(listOf("red pen", "yellow pen", "green pen", "blue pen", "white pen", "Undo", "Close", "Ask"), offers(phone.pen!!))
    }
}
