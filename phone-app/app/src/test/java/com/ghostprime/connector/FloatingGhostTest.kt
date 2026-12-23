package com.ghostprime.connector

import android.view.KeyEvent
import android.view.View
import android.widget.EditText
import android.widget.TextView
import android.window.OnBackInvokedCallback
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNotSame
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config

// The ghost over other apps, and its card: two windows of the accessibility service, with the app itself closed.
@RunWith(AndroidJUnit4::class)
class FloatingGhostTest {
    @get:Rule val phone = Phone()

    private val card get() = phone.windows.firstOrNull { w -> w.all().any { it is EditText } }
    private val ghost get() = phone.windows.firstOrNull { it.contentDescription?.startsWith("Ghost-Prime. Tap to talk") == true }
    private fun View.title() = all().filterIsInstance<TextView>().first { it.text == "Ghost-Prime" }

    @Before fun switchOn() {
        phone.accessibility()
        assertNotNull("the ghost", ghost)
    }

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
}
