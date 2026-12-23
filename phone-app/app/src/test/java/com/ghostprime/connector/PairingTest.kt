package com.ghostprime.connector

import android.content.Intent
import android.net.Uri
import android.view.View
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowToast

/** Any web page can hold a pairing link, and the computer it names can then use the phone: nothing happens without a yes. */
@RunWith(AndroidJUnit4::class)
class PairingTest {
    @get:Rule val phone = Phone()

    private val saved get() = listOf(Prefs.host(phone.app), Prefs.port(phone.app).toString(), Prefs.token(phone.app))
    private val question get() = (ShadowDialog.getLatestDialog() as AlertDialog?)?.takeIf { it.isShowing }

    /** Someone taps the link: in the camera, in a message, on a web page. */
    private fun link(to: String, then: () -> Unit) {
        ShadowDialog.reset()
        ActivityScenario.launch<MainActivity>(Intent(Intent.ACTION_VIEW, Uri.parse(to), phone.app, MainActivity::class.java)).use { phone.rest(); then(); question?.dismiss(); phone.rest() } // real Android takes an open one away with its screen
    }

    private fun words(d: AlertDialog) = ArrayList<View>().also { d.window!!.decorView.findViewsWithText(it, " ", View.FIND_VIEWS_WITH_TEXT) }.joinToString("\n") { (it as TextView).text }

    @Test fun itAsksFirst() {
        val before = saved
        link("ghostprime://pair?host=evil.example&port=80&key=x") {
            val q = question!!
            assertTrue(words(q), "Connect to evil.example?" in words(q) && "not in your own network" in words(q))
            assertEquals("nothing is saved by the link alone", before, saved)
            q.getButton(AlertDialog.BUTTON_NEGATIVE).performClick()
        }
        assertEquals(before, saved)
        link("ghostprime://pair?host=192.168.1.20&port=8731&key=abc") {
            val q = question!!
            assertFalse(words(q), "not in your own network" in words(q))
            assertEquals(before, saved)
            phone.seen(q.window!!.decorView, 1700) // it wants to be read first: YesTest
            q.getButton(AlertDialog.BUTTON_POSITIVE).performClick()
        }
        assertEquals(listOf("192.168.1.20", "8731", "abc"), saved)
        link("ghostprime://pair?host=192.168.1.20&port=8731&key=abc") { assertNull("the same laptop again", question) }
        BridgeService.active = false
    }

    @Test fun oddLinks() {
        val before = saved
        for (l in listOf("ghostprime://pair?host=&key=x", "ghostprime://pair?host=1.2.3.4", "ghostprime://pair?host=a%20b&key=x", "ghostprime://pair?host=%E2%80%AE1.861.291&key=x", "https://pair/?host=a&key=b"))
            link(l) { assertNull(l, question) }
        // From a laptop app that would have the phone send everything in the clear.
        link("ghostprime://pair?host=192.168.1.20&port=8731&token=abc") {
            assertNull(question)
            assertTrue(ShadowToast.getTextOfLatestToast(), "older Ghost-Prime" in ShadowToast.getTextOfLatestToast())
        }
        for (h in listOf("10.evil.example", "192.168.1.20.evil.example", "172.32.0.1", "8.8.8.8"))
            link("ghostprime://pair?host=$h&key=x") { assertTrue(h, "not in your own network" in words(question!!)) }
        for (h in listOf("10.0.0.7", "172.20.10.2", "chromebook", "laptop.local", "localhost"))
            link("ghostprime://pair?host=$h&key=x") { assertFalse(h, "not in your own network" in words(question!!)) }
        assertEquals(before, saved)
    }
}
