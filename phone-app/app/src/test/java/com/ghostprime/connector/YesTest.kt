package com.ghostprime.connector

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.view.accessibility.AccessibilityNodeInfo
import androidx.appcompat.app.AlertDialog
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.shadows.ShadowChoreographer
import org.robolectric.shadows.ShadowDialog
import java.util.concurrent.CountDownLatch

/** Lets [ms] pass with [window] on the screen. A real phone draws every step of an animation; this one has to be asked. */
fun Phone.seen(window: View, ms: Long = 1500) = repeat((ms / 48).toInt()) { window.requestLayout(); rest(48) }

/** A card that asks comes up by itself, over what you are tapping or typing at that moment. A yes counts only when you can have read it. */
@RunWith(AndroidJUnit4::class)
class YesTest {
    @get:Rule val phone = Phone()
    @After fun end() = ShadowChoreographer.setPaused(false) // or the app's own screen never closes

    private val approval get() = Turn("", listOf(use("request_approval", "action" to "Send the money")))
    private fun ask(vararg then: Turn): Engine.Question {
        phone.ai(FakeAi(approval, *then))
        phone.otherApp("Bank", "com.bank", "Send")
        Engine.submit("Send the money")
        phone.until("the question") { Engine.question != null }
        return Engine.question!!
    }

    /** A finger on the middle of this button, where the window [inside] has it now. A dialog's own view doesn't begin where its window does. */
    private fun View.tap(inside: View) = place().let { val o = inside.place(); inside.finger(it.exactCenterX() - o.left to it.exactCenterY() - o.top) }

    /** [window] shows a card with "Approve" for the question that is open. */
    private fun cards(window: () -> View) {
        fun yes() = window().button("Approve")
        phone.slowly()
        val first = ask(approval, approval, approval, Turn("Sent.", emptyList()))
        yes().performClick()
        assertEquals("the card has only just come", first, Engine.question)
        for (i in 1..4) { phone.rest(160); yes().tap(window()); assertEquals("and is hardly there after ${i * 160} ms", first, Engine.question) }
        phone.seen(window())
        val at = yes().place().let { it.exactCenterX() to it.exactCenterY() }
        yes().tap(window()); phone.rest(100)
        assertFalse("then it takes the tap", Engine.question === first)

        phone.until("the next question") { Engine.question != null }
        val second = Engine.question!!
        phone.until("its card") { runCatching { yes() }.isSuccess }
        for (i in 1..3) { window().finger(at); phone.rest(100); assertEquals("a double tap answers only one", second, Engine.question) }

        // Pressed too early and held until it would count.
        yes().place().let { p ->
            window().finger(p.exactCenterX() to p.exactCenterY(), up = false)
            phone.seen(window(), 2000)
            window().finger(p.exactCenterX() to p.exactCenterY(), up = false, what = MotionEvent.ACTION_UP); phone.rest(100)
            assertEquals("a press that began before it was there", second, Engine.question)
        }
        // What a screen reader does with a double tap, without a finger on the button.
        assertTrue(yes().performAccessibilityAction(AccessibilityNodeInfo.ACTION_CLICK, null)); phone.rest(100)
        assertFalse("a screen reader", Engine.question === second)

        phone.until("the third question") { Engine.question != null }
        val third = Engine.question!!
        phone.until("its card") { runCatching { yes() }.isSuccess }
        phone.seen(window(), 1400)
        yes().tap(window()); phone.rest(100)
        assertFalse("whoever reads first never notices", Engine.question === third)

        phone.until("the last question") { Engine.question != null }
        phone.until("its card") { runCatching { window().button("Deny") }.isSuccess }
        window().button("Deny").performClick()
        assertNull("no may be said at once", Engine.question)
        phone.until("the end") { !Engine.running }
    }

    @Test fun onTheFloatingCard() { phone.accessibility(); cards { phone.card!! } }

    @Test fun inTheApp() { phone.accessibility(); phone.open(); cards { phone.activity.window.decorView } }

    /** In the pocket, or while something else was in front, nobody saw it. */
    @Test fun afterTheScreenWasOff() {
        phone.accessibility()
        phone.slowly()
        val q = ask(Turn("Sent.", emptyList()))
        phone.seen(phone.card!!)
        phone.off(pin = false, later = true); phone.rest(3000); phone.on()
        phone.card!!.button("Approve").run { tap(phone.card!!); phone.seen(phone.card!!, 400); tap(phone.card!!) }
        assertEquals("the screen has only just come on", q, Engine.question)
        phone.seen(phone.card!!, 900)
        phone.card!!.run { button("Approve").tap(this) }; phone.rest(100)
        assertNull(Engine.question)
    }

    /** The laptop's questions, several at once: when one is answered the next moves up into its place. */
    @Test fun onTheControlTab() = FakeLaptop(listOf("user" to "Tidy up"), List(3) { "Question ${it + 1}?" to "What question ${it + 1} is about." }, mirroring = false).use { laptop ->
        // They may come only once the test looks: while the tab opens time runs, and then a card has long been there.
        val look = CountDownLatch(1)
        laptop.dawdle = { look.await() }
        phone.pair(laptop)
        phone.open()
        phone.tap(R.id.tabControl)
        val cards = phone.activity.findViewById<ViewGroup>(R.id.confirmList)
        fun yes() = cards.getChildAt(0).findViewById<View>(R.id.confirmYes)
        phone.slowly()
        look.countDown()
        phone.until("the questions") { cards.childCount == 3 }
        yes().performClick(); phone.rest(100)
        assertTrue("only just there", yes().isEnabled)
        val window = phone.activity.window.decorView
        phone.seen(window)
        val before = cards.getChildAt(1).place()
        yes().tap(window)
        phone.until("the first to go") { cards.childCount == 2 }
        phone.rest(32)
        assertTrue("the others move together", before != cards.getChildAt(0).place())
        for (i in 1..3) { yes().tap(window); phone.seen(window, 144); assertTrue("the second has only just moved there", yes().isEnabled) }
        phone.seen(window, 1200)
        yes().tap(window)
        phone.until("the second to go") { cards.childCount == 1 }
        cards.getChildAt(0).findViewById<View>(R.id.confirmNo).performClick()
        phone.until("the last to go") { cards.childCount == 0 }
    }

    /** A web page with a fast tapping game can open the link with one tap, and the next one hits "Connect". */
    @Test fun aComputerThatWantsToBePaired() {
        val before = Prefs.host(phone.app)
        val own = phone.open().intent
        phone.slowly()
        Activity::class.java.getDeclaredMethod("onNewIntent", Intent::class.java).apply { isAccessible = true }
            .invoke(phone.activity, Intent(Intent.ACTION_VIEW, Uri.parse("ghostprime://pair?host=evil.example&port=80&key=x")))
        phone.activity.intent = own // the test knows its screen by it, and would wait for ever for its end
        val d = ShadowDialog.getLatestDialog() as AlertDialog
        val yes = d.getButton(AlertDialog.BUTTON_POSITIVE); val window = d.window!!.decorView
        for (i in 1..5) { phone.seen(window, 240); yes.tap(window); phone.rest(16); assertTrue("it still asks after ${i * 256} ms", d.isShowing) }
        assertEquals(before, Prefs.host(phone.app))
        phone.seen(window, 480)
        yes.tap(window); phone.rest(100)
        assertFalse(d.isShowing)
        assertEquals("evil.example", Prefs.host(phone.app))
        BridgeService.active = false
    }
}
