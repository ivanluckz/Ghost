package com.ghostprime.connector

import android.app.KeyguardManager
import android.app.NotificationManager
import android.app.RemoteInput
import android.content.Intent
import android.os.Bundle
import android.os.PowerManager
import android.view.View
import android.view.accessibility.AccessibilityEvent
import android.widget.EditText
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

// ---------- The lock, as Android turns it ----------

private val Phone.guard get() = shadowOf(app.getSystemService(KeyguardManager::class.java))
private val Phone.power get() = shadowOf(app.getSystemService(PowerManager::class.java))

/** The power button. With a lock it is locked as soon as it is dark, unless that comes [later]. */
fun Phone.off(pin: Boolean = true, later: Boolean = false) {
    guard.setIsDeviceSecure(pin)
    power.turnScreenOn(false)
    if (!later) guard.setKeyguardLocked(true)
    rest(100)
}
/** It lights up, and shows its lock screen if it has one. */
fun Phone.on() { power.turnScreenOn(true); rest(100) }
/** The finger, the PIN, or a swipe where that is all it takes. */
fun Phone.unlock() { guard.setKeyguardLocked(false); app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT)); rest(100) }

/** What a locked phone lets the floating ghost do: nothing. Android lays its windows over the lock screen and never hides them. */
@RunWith(AndroidJUnit4::class)
@Config(sdk = [30, 31, 36])
class LockedTest {
    @get:Rule val phone = Phone()

    @Before fun start() { phone.accessibility(); assertNotNull(phone.ghost) }

    private val notes get() = shadowOf(phone.app.getSystemService(NotificationManager::class.java)).allNotifications.map { it.extras.getString("android.title") to it.extras.getString("android.text") }
    private val asks = Turn("", listOf(use("request_approval", "action" to "Send the money")))
    private fun nothing(why: String) = assertEquals(why, emptyList<View>(), phone.windows)

    private fun ask(): Engine.Question {
        phone.ai(FakeAi(asks, Turn("Sent.", emptyList())))
        phone.otherApp("Bank", "com.bank", "Send")
        Engine.submit("Send the money")
        phone.until("the question") { Engine.question != null }; phone.rest()
        return Engine.question!!
    }

    @Test fun anOpenCardWithTheLastAnswer() {
        phone.ai(FakeAi(Turn("Your PIN letter is in the blue folder.", emptyList())))
        Engine.submit("Where is my PIN letter?")
        phone.until("the answer") { !Engine.running }; phone.rest(300)
        assertTrue("Your PIN letter is in the blue folder." in phone.card!!.words())
        phone.off()
        nothing("locked, and dark")
        phone.on()
        nothing("on the lock screen")
        phone.unlock()
        assertNotNull("it comes back by itself", phone.ghost)
        assertNull("without its card", phone.card)
    }

    @Test fun aTaskThatRuns() {
        val ai = SlowAi()
        phone.ai(ai)
        phone.otherApp("Trails", "com.trails", "Start")
        Engine.submit("Find a hike"); phone.rest()
        assertNotNull("its light", phone.frame)
        phone.off(); phone.on()
        nothing("on the lock screen")
        ai.turns += Turn("", listOf(use("device", "action" to "flashlight_on"))) // the next step has a caption of its own
        phone.until("the step") { Engine.steps == 1 }; phone.rest()
        assertTrue("it goes on", Engine.running)
        nothing("not with the next step either")
        phone.unlock(); phone.rest()
        assertNotNull(phone.ghost)
        assertNotNull("the light is back too", phone.frame)
        phone.off(); phone.on()
        ai.turns += Turn("The lake above the village.", emptyList())
        phone.until("the end") { !Engine.running }; phone.rest()
        nothing("nor the answer")
        phone.unlock()
        assertTrue("it is there when you come back", "The lake above the village." in phone.card!!.words())
    }

    /** "Just do it" stays out of your way when all went well, after the lock too. */
    @Test fun aTaskThatEndsWithoutAWord() {
        val ai = SlowAi(); phone.ai(ai)
        Prefs.saveInstant(phone.app, true)
        for ((said, shown) in listOf("Done." to false, "There is no torch in this phone." to true)) {
            Engine.submit("Turn the torch on"); phone.rest()
            phone.off(); phone.on()
            ai.turns += Turn(said, emptyList())
            phone.until("the end") { !Engine.running }; phone.rest()
            phone.unlock(); phone.rest()
            assertNotNull(phone.ghost)
            assertEquals(said, shown, phone.card != null)
        }
    }

    @Test fun aQuestionThatIsOpen() {
        val q = ask()
        assertNotNull(phone.card)
        phone.off(); phone.on()
        nothing("on the lock screen")
        assertTrue("what waits is said there: $notes", ("Ghost-Prime needs you" to "Send the money") in notes)
        Engine.resolve(q, true); phone.rest()
        assertEquals("nobody can say yes to a locked phone", q, Engine.question)
        phone.unlock(); phone.seen(phone.card!!)
        phone.card!!.button("Approve").performClick()
        phone.until("the end") { !Engine.running }
        assertNull(Engine.question)
    }

    @Test fun noAndStopAlwaysWork() {
        val q = ask()
        phone.off(); phone.on()
        Engine.resolve(q, false); phone.rest(100)
        assertNull(Engine.question)
        phone.until("the end") { !Engine.running }

        phone.ai(SlowAi())
        phone.unlock()
        Engine.submit("Find a hike")
        phone.off(); phone.on()
        TaskReceiver().onReceive(phone.app, Intent(Notifications.ACTION_STOP))
        phone.until("the end") { !Engine.running }
    }

    @Test fun whileItListens() {
        phone.speech(); phone.ai(FakeAi())
        GhostPet.summon(); phone.rest()
        assertNotNull(Ears.active)
        phone.says("send my photos to", end = false)
        phone.off()
        assertNull("the microphone is off", Ears.active)
        phone.on()
        nothing("on the lock screen")
        assertFalse(Engine.running)
        phone.unlock()
        assertNull("and it doesn't go on by itself", Ears.active)
    }

    @Test fun thePen() {
        phone.ghost!!.finger(60f to 60f, up = false); phone.rest(600)
        assertNotNull(phone.pen)
        phone.off(); phone.on()
        nothing("so the PIN can be typed")
        phone.unlock()
        assertEquals(View.VISIBLE, phone.ghost!!.visibility)
    }

    /** Also on a phone without any lock: whoever takes it out of a pocket finds it as it always is. */
    @Test fun thePenGoesWithTheScreen() {
        phone.ghost!!.finger(60f to 60f, up = false); phone.rest(600)
        phone.off(pin = false, later = true)
        assertNull(phone.pen)
        assertNotNull(phone.ghost)
    }

    // ---------- What could still reach it ----------

    @Test fun nothingStartsFromThere() {
        phone.ai(FakeAi(Turn("Done.", emptyList())))
        FakeLaptop(emptyList()).use { laptop ->
            phone.pair(laptop)
            phone.off(); phone.on()
            for (words in listOf("Open my slides on my laptop", "Read me my last message")) {
                assertFalse(Engine.submit(words)); phone.rest()
                assertFalse(Engine.heard(words)); phone.rest()
                assertFalse(Engine.running)
            }
            assertEquals("not a byte went to the laptop", 0, laptop.wire.size())
        }
        nothing("and nothing opened")
    }

    /** "Add a task" in the notification: some phones let you answer it without unlocking. */
    @Test fun aReplyToTheNotification() {
        phone.ai(SlowAi())
        Engine.submit("Find a hike"); phone.rest()
        phone.off(); phone.on()
        val said = Intent(Notifications.ACTION_ADD)
        RemoteInput.addResultsToIntent(arrayOf(RemoteInput.Builder(Notifications.KEY_TASK).build()), said, Bundle().apply { putCharSequence(Notifications.KEY_TASK, "Then send it to Ann") })
        TaskReceiver().onReceive(phone.app, said); phone.rest()
        assertEquals(emptyList<String>(), Engine.queue.toList())
        assertTrue("it says why: $notes", notes.any { "Unlock your phone first" in it.second.orEmpty() })
        phone.unlock()
        GhostPet.summon(); phone.rest()
        assertEquals("the words are not lost", "Then send it to Ann", phone.card!!.all().filterIsInstance<EditText>().first().text.toString())
        TaskReceiver().onReceive(phone.app, said)
        assertEquals("unlocked it works as always", listOf("Then send it to Ann"), Engine.queue.toList())
    }

    /** The card can be called while the floating ghost is switched off. */
    @Test fun theCardWithoutTheGhost() {
        Prefs.savePet(phone.app, false); GhostPet.refresh(); phone.rest()
        GhostPet.summon(); phone.rest()
        assertNotNull(phone.card)
        phone.off(); phone.on()
        nothing("on the lock screen")
        GhostPet.summon(); phone.rest()
        nothing("nor can it be called there")
        phone.unlock()
        nothing("it was only called once")
    }

    /** The corner swipe, the button at the side or the tile on a locked phone: first the PIN, then the card. */
    @Test fun callingItAsksForTheUnlock() {
        phone.off(); phone.on()
        val a = Robolectric.buildActivity(SummonActivity::class.java).setup(); phone.rest()
        nothingBut(a.get().window.decorView)
        phone.unlock(); phone.rest()
        assertTrue(a.get().isFinishing)
        assertNotNull(phone.card)
        a.pause().stop().destroy()

        phone.off(); phone.on()
        val b = Robolectric.buildActivity(SummonActivity::class.java).setup(); phone.rest()
        phone.guard.setKeyguardLocked(true); phone.rest() // thought better of it
        assertTrue(b.get().isFinishing)
        assertNull(phone.card)
        b.pause().stop().destroy()
    }

    private fun nothingBut(own: View) = assertEquals(listOf(own), phone.windows)

    /** Between the lock and the word of it: whoever touches the ghost then gets nothing, and it goes. */
    @Test fun aTapThatIsQuickerThanTheBroadcast() {
        phone.ai(FakeAi())
        phone.guard.setIsDeviceSecure(true); phone.guard.setKeyguardLocked(true)
        phone.ghost!!.finger(60f to 60f); phone.rest(100)
        nothing("a tap")
        phone.unlock()
        phone.guard.setKeyguardLocked(true)
        phone.ghost!!.finger(60f to 60f, up = false); phone.rest(600)
        nothing("nor does holding it bring the pen")
    }

    // ---------- When it goes and when it comes ----------

    @Test fun aPhoneWithoutALock() {
        repeat(2) {
            phone.off(pin = false, later = true)
            assertNotNull(phone.ghost)
            phone.on()
            assertNotNull(phone.ghost)
        }
    }

    /** No PIN, but a lock screen to swipe away. */
    @Test fun aPhoneThatOnlyWantsASwipe() {
        phone.off(pin = false); phone.on()
        nothing("on the lock screen")
        phone.unlock()
        assertNotNull(phone.ghost)
    }

    /** "Lock 5 seconds after the screen goes dark": Android tells nobody when it does that. */
    @Test fun aLockThatComesLaterInTheDark() {
        phone.off(later = true)
        nothing("it can lock itself any moment now")
        phone.on()
        assertNotNull("it hadn't", phone.ghost)
        phone.off(later = true); phone.rest(5000)
        phone.guard.setKeyguardLocked(true); phone.on()
        nothing("this time it had")
        phone.unlock()
        assertNotNull(phone.ghost)
    }

    /** "Lock down" in the power menu, or a screen saver: the screen never went off. */
    @Test fun aLockWithoutAWord() {
        phone.guard.setIsDeviceSecure(true); phone.guard.setKeyguardLocked(true)
        phone.service.onAccessibilityEvent(AccessibilityEvent.obtain(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED).apply { packageName = "com.android.systemui" }); phone.rest(100)
        nothing("the lock screen has come up")
        phone.guard.setKeyguardLocked(false)
        phone.service.onAccessibilityEvent(AccessibilityEvent.obtain(AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED).apply { packageName = "com.trails" }); phone.rest(100)
        assertNotNull(phone.ghost)

        phone.app.sendBroadcast(Intent(Intent.ACTION_DREAMING_STARTED)); phone.rest(100)
        nothing("behind a screen saver it locks itself, too")
        phone.app.sendBroadcast(Intent(Intent.ACTION_DREAMING_STOPPED)); phone.rest(100)
        assertNotNull(phone.ghost)
    }

    /** Some phones say it a moment before it is so. */
    @Test fun aLockThatIsSlowToOpen() {
        phone.off(); phone.on()
        phone.app.sendBroadcast(Intent(Intent.ACTION_USER_PRESENT)); phone.rest(100)
        nothing("not yet")
        phone.guard.setKeyguardLocked(false); phone.rest(600)
        assertNotNull(phone.ghost)
    }

    @Test fun afterARestartOfTheService() {
        phone.off(); phone.on()
        phone.service.onDestroy(); phone.rest()
        phone.accessibility()
        nothing("on the lock screen")
        phone.unlock()
        assertNotNull(phone.ghost)
        phone.service.onDestroy(); phone.rest()
        assertTrue("nobody asks about the lock any more", shadowOf(phone.app).registeredReceivers.none { it.broadcastReceiver === Lock })
    }

    /** The app in front when it locks: it has its own card, and the ghost doesn't take its place on the lock screen. */
    @Test fun withTheAppInFront() {
        phone.open()
        phone.off()
        phone.leave(); phone.on()
        assertNull(phone.ghost)
        phone.unlock()
        assertNotNull("the ghost is for the other apps", phone.ghost)
        phone.comeBack()
        assertNull(phone.ghost)
    }
}
