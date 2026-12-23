package com.ghostprime.connector

import android.Manifest
import android.widget.EditText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import java.util.concurrent.CountDownLatch

/** When Android asks whether this app may send notifications (13 and later). It does so in a window of its own, so never while a task starts:
 *  the task would find that question on the screen, and could answer it. */
@RunWith(AndroidJUnit4::class)
class AllowTest {
    @get:Rule val phone = Phone()

    private val window get() = phone.activity.window.decorView
    private fun field(hint: String) = window.all().filterIsInstance<EditText>().first { it.hint?.toString() == hint }
    private fun press(what: String) { window.button(what).performClick(); phone.rest() }
    /** What Android was last told to ask for, a new one every time. */
    private val asked get() = shadowOf(phone.activity).lastRequestedPermission
    private fun forNotifications() = assertEquals(listOf(Manifest.permission.POST_NOTIFICATIONS), asked?.requestedPermissions?.toList())

    private fun save(key: String) {
        phone.tap(R.id.headSettings)
        field("API key").setText(key)
        press("Save")
    }

    @Test fun whenTheKeyIsSaved() {
        phone.open()
        assertNull("not before there is a use for it", asked)
        save("AIza-not-a-real-key-0123456789")
        forNotifications()
        assertTrue("${window.words()}", window.words().any { it.startsWith("Saved.") })
    }

    @Test fun notWhenItIsTakenAway() {
        phone.ai(FakeAi())
        phone.open()
        val before = asked
        save("")
        assertEquals("", Prefs.aiKey(phone.app, "gemini"))
        assertSame(before, asked)
    }

    /** Who has a key already and never got to answer: the app was closed over the question, or Android took the permission back. */
    @Test fun whenTheAppIsOpened() {
        phone.ai(FakeAi())
        phone.open()
        forNotifications()
        val before = asked
        phone.look(night = false) // the same screen once more
        assertTrue("not again", asked == null || asked === before)
    }

    /** Azure can take its time over a key. Who has gone on to another app meanwhile isn't asked there, but the next time. */
    @Test fun notOverAnotherApp() {
        val slow = CountDownLatch(1)
        FakeAzure().install()
        val line = AiClient.open
        AiClient.open = { slow.await(); line(it) }
        phone.open()
        phone.tap(R.id.headSettings)
        window.list("AI").setSelection(AiClient.PROVIDERS.keys.indexOf("azure")); phone.rest()
        field("my-resource, or its whole address").setText("my-res")
        field("API key").setText("good-key")
        field("Its name in Azure, such as gpt-6-luna").setText("plain")
        press("Save")
        phone.leave()
        slow.countDown()
        phone.until("the answer") { window.words().any { it.startsWith("Saved and tested.") } }
        assertNull(asked)
        phone.close(); phone.open()
        forNotifications()
    }

    @Test fun notWhenItIsAllowed() {
        shadowOf(phone.app).grantPermissions(Manifest.permission.POST_NOTIFICATIONS)
        phone.ai(FakeAi())
        phone.open()
        save("AIza-not-a-real-key-0123456789")
        assertNull(asked)
    }

    @Test fun notWhileATaskRuns() {
        phone.accessibility(); phone.ai(SlowAi())
        Engine.submit("What is new in Kigali?")
        phone.open()
        save("AIza-another-not-real-key-012345")
        assertTrue(Engine.running)
        assertNull(asked)
    }

    @Test fun notWithAMessage() {
        phone.accessibility(); phone.ai(SlowAi()); phone.open()
        val before = asked
        field("Ask Ghost-Prime…").setText("What is new in Kigali?")
        press("Send")
        assertTrue("it starts at once", Engine.running)
        assertSame("and nothing comes over it", before, asked)
    }

    @Test fun notWhileYouSpeak() {
        phone.accessibility(); phone.ai(SlowAi()); phone.speech(); phone.open()
        val before = asked
        press("Speak tasks")
        phone.says("What is new in Kigali", end = true); phone.rest()
        assertTrue(Engine.running)
        assertSame(before, asked)
    }

    @Test @Config(sdk = [31]) fun neverBeforeAndroid13() {
        phone.open()
        save("AIza-not-a-real-key-0123456789")
        assertNull(asked)
    }
}
