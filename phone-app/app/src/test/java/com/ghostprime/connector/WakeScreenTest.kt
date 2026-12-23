package com.ghostprime.connector

import android.Manifest
import android.app.KeyguardManager
import android.app.NotificationManager
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Rect
import android.os.Looper
import android.os.PowerManager
import android.view.View
import android.view.ViewGroup
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController

/** "Hey Ghost" on a locked phone: the real service and the real screen; only the word itself, the speech and the AI are made up. */
@RunWith(AndroidJUnit4::class)
class WakeScreenTest {
    @get:Rule val phone = Phone()
    private val app = OtherApp(phone)
    private val spotter = WakeService.makeSpotter
    private var service: ServiceController<WakeService>? = null
    private val wake get() = service!!.get()
    private val lock get() = shadowOf(phone.app.getSystemService(KeyguardManager::class.java))

    @Before fun start() {
        WakeService.hold("test") // the microphone belongs to somebody else, so it only wakes when the test says so
        WakeService.makeSpotter = { object : Spotter { override fun hears(samples: FloatArray) = false; override fun close() {} } }
        phone.speech()
        phone.accessibility()
        lock.setKeyguardLocked(true)
    }

    @After fun end() {
        service?.destroy()
        WakeService.release("test")
        WakeService.makeSpotter = spotter
    }

    private fun call() {
        service = Robolectric.buildService(WakeService::class.java, Intent().putExtra("fromApp", true)).create().startCommand(0, 1)
        wake.wake()
        phone.rest(100)
    }

    /** Says "Hey Ghost" and does [then] with the screen that comes. */
    private fun hey(then: (WakeActivity) -> Unit) {
        call()
        assertEquals(WakeActivity::class.java.name, shadowOf(phone.app).nextStartedActivity.component!!.className)
        ActivityScenario.launch(WakeActivity::class.java).use { s -> s.onActivity { then(it) } }
    }

    private val WakeActivity.root get() = findViewById<ViewGroup>(android.R.id.content).getChildAt(0)
    private val WakeActivity.words get() = root.words()

    /** The screen with the frame of light over it. */
    private fun look(a: WakeActivity, name: String, least: Double = 4.5) {
        val b = phone.shot(a.window.decorView)
        phone.frame?.let { Canvas(b).drawBitmap(phone.shot(it), 0f, 0f, null) }
        java.io.File("build/screens/floating-lock-$name.png").outputStream().use { b.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        assertEquals("$name: hard to read", emptyList<String>(), phone.faint(a.window.decorView, least = least))
        assertEquals("$name: doesn't fit", emptyList<String>(), a.root.cut())
    }

    private fun aQuestion(night: String) = hey { a ->
        val ai = SlowAi()
        phone.ai(ai); wake.makeProvider = { _, _ -> ai }
        phone.rest(700); phone.slowly(); phone.rest(400)
        assertEquals(listOf("Listening…"), a.words)
        look(a, "1-listening-$night")
        assertNull("no second ghost", phone.ghost)
        phone.says("what is the last bus back from the lake on", end = false); phone.rest(700)
        look(a, "2-hearing-$night")
        phone.says("What is the last bus back from the lake on Saturday?", end = true); phone.rest(700)
        assertEquals(listOf("Thinking…", "What is the last bus back from the lake on Saturday?"), a.words)
        look(a, "3-thinking-$night")
        ai.turns += Turn("The last bus back leaves the old gate at 17:40 on Saturdays. After that only the night line runs, at 22:15.", emptyList())
        phone.until("the answer") { "17:40" in a.words.last() }; phone.rest(900)
        assertEquals("What is the last bus back from the lake on Saturday?", a.words.first())
        look(a, "4-answer-$night")
        assertFalse(a.isFinishing)
        phone.rest(3000 + 60 * 110)
        assertTrue("it has been there long enough to read", a.isFinishing)
    }

    @Test fun aQuestionByNight() = aQuestion("night")
    @Test fun aQuestionByDay() { phone.look(night = false); aQuestion("day") }

    private fun somethingBehindTheLock(night: String) = hey { a ->
        phone.rest(700); phone.slowly()
        phone.says("Send the notes to my laptop", end = true); phone.rest(900)
        assertEquals(listOf("Unlock to continue", "Send the notes to my laptop", "Unlock"), a.words)
        look(a, "5-unlock-$night")
        // A tap on the button is for the button.
        val b = a.root.button("Unlock").place()
        a.window.superDispatchTouchEvent(android.view.MotionEvent.obtain(0, 0, 3, 0f, 0f, 0))
        tap(a, b.exactCenterX(), b.exactCenterY())
        assertFalse("still there", a.isFinishing)
        lock.setKeyguardLocked(false); phone.rest(300)
        assertTrue("unlocked: the real app takes over", a.isFinishing)
    }

    @Test fun somethingBehindTheLockByNight() = somethingBehindTheLock("night")
    @Test fun somethingBehindTheLockByDay() { phone.look(night = false); somethingBehindTheLock("day") }

    // ---------- "Unlock your phone and I'll do it" ----------

    private val late = "Write to Mum that I am late"

    /** Says something that takes the whole phone. Comes back with what the Assistant is given from then on. */
    private fun asksForMore(): List<String> {
        val whole = FakeAi(Turn("Written.", emptyList())); phone.ai(whole)
        val harmless = FakeAi(Turn("", listOf(use("unlock_phone")))); wake.makeProvider = { _, _ -> harmless }
        phone.says(late, end = true)
        phone.until("it to ask for the unlock") { wake.scene.unlock }
        phone.rest(300)
        return whole.given
    }
    private fun List<String>.begun() = any { late in it }
    private fun nothing(given: List<String>, why: String) { phone.rest(3000); assertEquals(why, emptyList<String>(), given.toList()); assertFalse(why, Engine.running) }
    private fun done(given: List<String>) { phone.until("what was asked to begin") { given.begun() }; phone.until("its end") { !Engine.running } }

    /** The PIN pad is left with Back or goes dark, and then you unlock as always. Android tells the screen that asked for the PIN nothing about that. */
    @Test fun unlockedWithTheFinger() = hey { a ->
        val given = asksForMore()
        phone.off(); phone.rest(20_000); phone.on()
        nothing(given, "still locked")
        assertFalse(a.isFinishing)
        phone.unlock()
        done(given)
        assertTrue("its screen isn't in the way", a.isFinishing)
    }

    /** By then it may have been anybody who asked. But whoever reads it there and presses "Unlock" means it. */
    @Test fun unlockedMuchLater() = hey { a ->
        val given = asksForMore()
        phone.off(); phone.rest(61_000); phone.on(); phone.unlock()
        wake.onScene!!(wake.scene) // what it shows when the phone is turned and its screen made anew
        nothing(given, "too late to go on by itself")
        assertFalse(a.isFinishing)
        a.root.button("Unlock").performClick()
        done(given)
        assertTrue(a.isFinishing)
    }

    /** It isn't wanted any more, or somebody else has asked. */
    @Test fun closedWithATap() = closed { a ->
        val at = a.root.all().filterIsInstance<TextView>().first { it.text == "Unlock to continue" }.place()
        tap(a, at.exactCenterX(), at.exactCenterY())
    }
    /** This is what Back comes down to in Android 11 to 16. Robolectric's own Back goes past the app's finish(). */
    @Test fun closedWithBack() = closed { a -> a.finishAfterTransition(); phone.rest(100) }

    private fun closed(how: (WakeActivity) -> Unit) = hey { a ->
        val given = asksForMore()
        how(a)
        assertTrue(a.isFinishing)
        phone.off(); phone.on(); phone.unlock()
        nothing(given, "taken back")
    }

    @Test fun somethingElseIsSaid() = hey { a ->
        val given = asksForMore()
        wake.wake(); phone.rest(300)
        assertEquals(listOf("Listening…"), a.words)
        phone.unlock()
        nothing(given, "the new words count")
    }

    /** Some makers let no app open a screen over the lock. Then there is only the voice, and the finger. */
    @Test fun withoutAScreenOverTheLock() {
        call()
        val given = asksForMore()
        phone.off(); phone.on(); phone.unlock()
        done(given)
    }

    // ---------- What it needs is gone ----------

    private val notes get() = shadowOf(phone.app.getSystemService(NotificationManager::class.java)).allNotifications.map { it.extras.getString("android.text") }
    private val header get() = phone.activity.findViewById<TextView>(R.id.headerStatus).text.toString()

    /** Whoever stops the app, the cleaner of some phones for one, takes the Accessibility switch with it (looked up in Android 11 to 16). Without
     *  it Android lets nobody open the app from here, and doesn't say so. */
    @Test fun withoutTheAccessibilitySwitch() {
        lock.setKeyguardLocked(false)
        phone.ai(FakeAi())
        call()
        phone.says("Open", end = false)
        GhostAccessibilityService.instance = null; GhostPet.refresh()
        phone.says("Open WhatsApp", end = true); phone.rest(300)
        assertTrue("$notes", notes.any { "Turn on the Accessibility switch" in it.orEmpty() })
        phone.open()
        assertEquals("Turn on Accessibility", header)
        assertFalse("it has taken you there", notes.any { "Accessibility" in it.orEmpty() })
        phone.accessibility(); phone.rest(1100)
        assertTrue(header, header.startsWith("Ready"))
    }

    /** It was allowed "only this time", and that time is over. */
    @Test fun withoutTheMicrophone() {
        lock.setKeyguardLocked(false)
        val mic = Manifest.permission.RECORD_AUDIO
        shadowOf(phone.app).denyPermissions(mic)
        Prefs.saveWake(phone.app, true)
        phone.open()
        val question = shadowOf(phone.activity).lastRequestedPermission
        assertEquals("it asks for it", AssistantPanel.REQ_WAKE to listOf(mic), question?.requestCode to question?.requestedPermissions?.toList())
        fun answer(vararg given: Int) = phone.activity.onRequestPermissionsResult(AssistantPanel.REQ_WAKE, Array(given.size) { mic }, given)
        answer()
        assertTrue("another question was open: nobody said no", Prefs.wake(phone.app))

        shadowOf(phone.app).grantPermissions(mic)
        while (shadowOf(phone.app).nextStartedActivity != null) { /* the app itself */ }
        answer(PackageManager.PERMISSION_GRANTED)
        phone.leave(); phone.comeBack()
        assertEquals(WakeService::class.java.name, shadowOf(phone.app).nextStartedService?.component?.className)
        assertNull("that is all: it was set up before", shadowOf(phone.app).nextStartedActivity)

        shadowOf(phone.app).denyPermissions(mic)
        phone.leave(); phone.comeBack()
        answer(PackageManager.PERMISSION_DENIED); phone.rest()
        assertFalse("its switch doesn't say that it listens", Prefs.wake(phone.app))
        assertTrue("${phone.front.words()}", "\"Hey Ghost\" is off: it needs the microphone." in phone.front.words())
        val last = shadowOf(phone.activity).lastRequestedPermission
        phone.leave(); phone.comeBack()
        assertSame("a no is a no", last, shadowOf(phone.activity).lastRequestedPermission)
    }

    private fun tap(a: WakeActivity, x: Float, y: Float) {
        val t = android.os.SystemClock.uptimeMillis()
        for ((i, what) in listOf(android.view.MotionEvent.ACTION_DOWN, android.view.MotionEvent.ACTION_UP).withIndex()) a.dispatchTouchEvent(android.view.MotionEvent.obtain(t, t + 30L * i, what, x, y, 0))
        phone.rest(100)
    }

    @Test fun aTapOnTheWordsClosesIt() = hey { a ->
        phone.rest(700)
        val at = a.root.all().filterIsInstance<TextView>().first { it.text == "Listening…" }.place()
        tap(a, at.exactCenterX(), at.exactCenterY())
        assertTrue(a.isFinishing)
    }

    /** Mostly it is said to a dark phone. The ghost waits until this screen has woken it, but not until the broadcast about that comes. */
    @Test fun itComesAliveWithTheScreen() = comesAlive { a -> for (v in a.root.all()) v.onScreenStateChanged(View.SCREEN_STATE_ON) }

    /** Views aren't told when a screen comes on that showed the time all along. */
    @Test fun itComesAliveOnAnAlwaysOnDisplay() = comesAlive { a -> a.onWindowFocusChanged(true) }

    private fun comesAlive(on: (WakeActivity) -> Unit) {
        val power = shadowOf(phone.app.getSystemService(PowerManager::class.java))
        power.turnScreenOn(false)
        hey { a ->
            phone.rest(700); phone.slowly()
            var pictures = 0
            val pixel = Canvas(Bitmap.createBitmap(1, 1, Bitmap.Config.ARGB_8888)).apply { scale(1f / a.root.width, 1f / a.root.height) }
            a.root.viewTreeObserver.addOnPreDrawListener { pictures++; a.root.draw(pixel); true }
            a.root.draw(pixel)
            phone.rest(1000); pictures = 0; phone.rest(1000)
            assertEquals("in the dark", 0, pictures)
            power.setIsInteractive(true)
            on(a)
            phone.rest(1000)
            assertTrue("$pictures pictures in the first second", pictures in 15..31)
        }
    }

    @Test fun withBigLettersOnASmallPhone() {
        RuntimeEnvironment.setQualifiers("+w320dp-h568dp"); RuntimeEnvironment.setFontScale(1.5f)
        hey { a ->
            phone.rest(700); phone.slowly()
            phone.says("Send the notes of today to my laptop", end = true); phone.rest(900)
            look(a, "7-small-night", least = 3.0) // what WCAG AA asks for letters this big
            val unlock = a.root.button("Unlock").place()
            assertTrue("Unlock is at ${unlock.toShortString()}", Rect(0, 0, a.root.width, a.root.height).contains(unlock))
        }
    }

    /** It used to end after twelve lines. */
    @Test fun aLongAnswerCanBeReadToItsEnd() = hey { a ->
        val ai = SlowAi()
        phone.ai(ai); wake.makeProvider = { _, _ -> ai }
        phone.rest(700); phone.slowly()
        phone.says("Tell me about the two lakes above the village and which of them is warm enough to swim in", end = true); phone.rest(700)
        val end = "Both have a bus stop."
        ai.turns += Turn(List(9) { "The upper lake is fed by melt water and stays below 14 degrees all summer. The lower one gets to 21 degrees." }.joinToString(" ") + " " + end, emptyList())
        phone.until("the answer") { a.words.last().endsWith(end) }; phone.rest(900)
        look(a, "6-long-night")
        val s = a.root.all().filterIsInstance<android.widget.ScrollView>().first()
        assertTrue("there is more to read", s.canScrollVertically(1))
        // Reading takes time: it stays while a finger moves on it, and goes when the time is over again.
        repeat(4) { phone.rest(15_000); a.dispatchTouchEvent(android.view.MotionEvent.obtain(0, 0, android.view.MotionEvent.ACTION_MOVE, 500f, 900f, 0)) }
        assertFalse(a.isFinishing)
        phone.rest(21_100)
        assertTrue(a.isFinishing)
    }

    @Test fun theCaptionAndTheFloatingGhostComeBack() {
        hey { a ->
            phone.rest(500)
            assertNull(phone.ghost)
            assertNotNull("the frame is there", phone.frame)
            a.finish()
        }
        phone.rest(700)
        assertNull(Overlay.stage)
        assertEquals("the phone is still locked", emptyList<View>(), phone.windows)
        phone.unlock(); phone.rest(700)
        assertNotNull(phone.ghost)
    }
}
