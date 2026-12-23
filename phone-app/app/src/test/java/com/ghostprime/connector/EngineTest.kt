package com.ghostprime.connector

import android.app.KeyguardManager
import android.app.NotificationManager
import android.media.AudioManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

// The Assistant behind its faces: what becomes of the words that reach it while it is at something.
@RunWith(AndroidJUnit4::class)
class EngineTest {
    @get:Rule val phone = Phone()

    private val said = ArrayList<String>()
    private val asked = ArrayList<String>()
    private val notes = ArrayList<String>()
    private val face = object : Engine.Face {
        override fun user(text: String) { asked += text }
        override fun answer(text: String, stopped: Boolean, failed: Boolean) { said += (if (failed) "FAILED: " else if (stopped) "STOPPED: " else "") + text }
        override fun note(text: String) { notes += text }
    }

    @Before fun look() { phone.accessibility(); Engine.attach(face) }
    @After fun leave() = Engine.detach(face)

    private val approval = Turn("", listOf(use("request_approval", "action" to "Send it")))
    private fun words(text: String) = Turn(text, emptyList())

    // ---------- Words that come while a card is open ----------

    // A card can stay open for hours. What is said meanwhile was thrown away.
    @Test fun whatIsSaidDuringAnApprovalComesNext() {
        phone.ai(FakeAi(approval, words("Sent."), words("Here is the way.")))
        Engine.submit("Write to Anna")
        phone.until("the card") { Engine.question != null }
        val card = Engine.question
        assertTrue(Engine.heard("Show me the way home"))
        assertEquals(listOf("Show me the way home"), Engine.queue)
        assertEquals("That comes next. Tap Approve or Deny first.", notes.last())
        assertEquals("the card is still there", card, Engine.question)
        Engine.resolve(card!!, true)
        phone.until("both") { said.size == 2 && !Engine.running }
        assertEquals(listOf("Write to Anna", "Show me the way home"), asked)
        assertEquals(listOf("Sent.", "Here is the way."), said)
    }

    @Test fun aSpokenYesIsNeitherAYesNorATask() {
        phone.ai(FakeAi(approval, words("Sent.")))
        Engine.submit("Write to Anna")
        phone.until("the card") { Engine.question != null }
        for (yes in listOf("Yes", "yes, please.", "OK do it", "approve", "No", "no thanks", "Oui", "d'accord", "Yego", "oya", "Ndiyo", "hapana", "Ja", "Nein!")) {
            notes.clear()
            assertTrue(Engine.heard(yes))
            assertEquals("$yes: consent stays a tap", listOf("Tap Approve or Deny. I don't take that by voice."), notes)
            assertTrue("$yes: ${Engine.queue}", Engine.question != null && Engine.queue.isEmpty())
        }
        Engine.resolve(Engine.question!!, true)
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("Sent."), said)
    }

    @Test fun aSwitchDoesNotWaitForTheCard() {
        phone.ai(FakeAi(approval, words("Sent.")))
        Engine.submit("Write to Anna")
        phone.until("the card") { Engine.question != null }
        Engine.heard("louder")
        assertTrue("${Engine.queue}", Engine.queue.isEmpty())
        assertEquals(listOf("Louder: Done."), notes)
        Engine.submit("flashlight on") // there is none
        assertEquals("Flashlight on: This phone has no flashlight.", notes.last())
        Engine.resolve(Engine.question!!, true)
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("Sent."), said)
    }

    // ---------- Reading aloud ----------

    // Speech goes out like music, which "silent" doesn't mute: what is in your newest mail, for the whole room.
    @Test fun aLockedOrSilentPhoneKeepsQuiet() {
        val lock = shadowOf(phone.app.getSystemService(KeyguardManager::class.java))
        val sound = phone.app.getSystemService(AudioManager::class.java)
        phone.ai(FakeAi(words("One."), words("Two."), words("Three."), words("Four."), approval, words("Five."), words("Six.")))
        fun ask(answer: String) { phone.until(answer) { said.lastOrNull() == answer } }
        Engine.submit("1"); ask("One.")
        assertEquals("One.", phone.aloud())
        for ((mode, answer) in listOf(AudioManager.RINGER_MODE_VIBRATE to "Two.", AudioManager.RINGER_MODE_SILENT to "Three.")) {
            sound.ringerMode = mode
            Engine.submit("2"); ask(answer)
            assertNull(phone.aloud())
        }
        sound.ringerMode = AudioManager.RINGER_MODE_NORMAL
        Engine.submit("4"); lock.setKeyguardLocked(true) // while it works
        ask("Four.")
        assertNull(phone.aloud())
        lock.setKeyguardLocked(false)
        Engine.submit("5"); lock.setKeyguardLocked(true)
        phone.until("the card") { Engine.question != null }
        assertNull("nor its question", phone.aloud())
        lock.setKeyguardLocked(false)
        Engine.resolve(Engine.question!!, true); ask("Five.")
        assertEquals("Five.", phone.aloud())
        assertTrue(Engine.submit("6")); ask("Six.")
        assertEquals("Six.", phone.aloud())
    }

    // ---------- The phone closes the app ----------

    /** A new process, which has nothing of the old one but what was saved. */
    private fun anew() {
        fun field(name: String) = Engine::class.java.getDeclaredField(name).apply { isAccessible = true }
        Engine.detach(face)
        (field("log").get(Engine) as ArrayDeque<*>).clear()
        for (seen in listOf(asked, said, notes)) seen.clear()
        field("ctx").set(Engine, null)
        Engine.init(phone.app)
        Engine.attach(face)
    }

    private fun notifications() = shadowOf(phone.app.getSystemService(NotificationManager::class.java)).allNotifications.map { it.extras.getString("android.title") }

    // Many cheap phones close whatever isn't on screen. "Ghost-Prime is waiting for the internet" then stood there for days, with nobody waiting.
    @Test fun aTaskThatWasCutOffIsNamed() {
        phone.ai(FakeAi(approval, words("Sent."), words("Here is the way."), words("Good.")))
        Engine.submit("Write to Anna")
        phone.until("the card") { Engine.question != null }
        Engine.submit("Show me the way home")
        val left = Prefs.tasks(phone.app)
        assertEquals(listOf("Write to Anna", "Show me the way home"), left)
        Engine.resolve(Engine.question!!, true)
        phone.until("both") { said.size == 2 && !Engine.running }
        anew()
        assertEquals("both are done", listOf<String>(), asked + notes)

        Prefs.saveTasks(phone.app, left) // as if it had been closed in the middle
        Notifications.running(phone.app, 1)
        Notifications.attention(phone.app, "Send it")
        repeat(2) { // and once more before anybody has looked
            anew()
            assertEquals("nobody is working or waiting", listOf<String>(), notifications())
            assertEquals(listOf("Write to Anna"), asked)
            assertEquals(listOf("Ghost-Prime was closed in the middle of this, so it may not be finished. Ask again if you still want it. Not begun: Show me the way home"), notes)
            phone.rest(5000)
            assertTrue("it doesn't go on by itself", !Engine.running && said.isEmpty())
        }
        Engine.submit("How are you?")
        phone.until("the answer") { said.isNotEmpty() && !Engine.running }
        anew()
        assertEquals("told", listOf<String>(), asked + notes)
    }
}
