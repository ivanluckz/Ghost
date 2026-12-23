package com.ghostprime.connector

import android.Manifest
import android.app.ActivityManager
import android.app.ApplicationExitInfo
import android.content.Intent
import android.graphics.Color
import android.graphics.Rect
import android.os.Process
import android.os.SystemClock
import android.view.View
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowActivityManager.ApplicationExitInfoBuilder
import org.robolectric.shadows.ShadowProcess
import kotlin.concurrent.thread

/** What a phone does whose graphics driver, or whose processor, takes the whole app down: it must come up again without what it died of. */
@RunWith(AndroidJUnit4::class)
class TrialTest {
    @get:Rule val phone = Phone()
    private val spotter = WakeService.makeSpotter
    private var pid = 4000

    @Before fun start() { Trial.forget(); ShadowProcess.setPid(pid) }
    @After fun end() { Trial.forget(); WakeService.makeSpotter = spotter }

    /** The process is gone in the middle of what it was doing. [reason] is what Android wrote down about it, null for nothing. */
    private fun dies(reason: Int? = ApplicationExitInfo.REASON_CRASH_NATIVE, status: Int = 11) {
        if (reason != null) shadowOf(phone.app.getSystemService(ActivityManager::class.java)).addApplicationExitInfo(
            ApplicationExitInfoBuilder.newBuilder().setProcessName(phone.app.packageName).setPid(pid).setReason(reason).setStatus(status).build())
        phone.close()
        Trial.forget()
        ShadowProcess.setPid(++pid)
        Engine.newChat() // what was said is gone with it
    }

    private fun words() = phone.activity.window.decorView.words()
    private val excuse = "I turned Liquid glass off"
    /** Whether the line that says so is on screen without scrolling. */
    private fun seen(what: String = excuse): Boolean {
        val line = phone.activity.window.decorView.all().first { it is TextView && what in it.text }
        return phone.free().contains(line.place()) && line.getGlobalVisibleRect(Rect())
    }

    /** Opens the app, and the first picture is drawn. */
    private fun opens() { phone.open(); phone.shot() }

    @Test fun afterTwoDeathsItStartsWithoutGlassAndSaysSoOnce() {
        opens()
        assertEquals("a good phone", GlassTier.FULL, Glass.tier)
        dies()
        opens()
        assertEquals("once may be anything", GlassTier.FULL, Glass.tier)
        assertTrue(words().none { excuse in it })
        dies()
        opens()
        assertEquals("twice in a row", GlassTier.SOLID, Glass.tier)
        assertEquals("and it says why: ${words()}", 1, words().count { excuse in it })
        phone.picture("glass-died")
        assertTrue("where it is seen at once", seen())

        phone.tap(R.id.headSettings)
        assertTrue("the settings know too: ${words()}", words().any { it.startsWith("Off, because the app closed by itself twice") })
        phone.picture("glass-died-settings")
        phone.tap(R.id.headSettings)

        phone.rest(9000)
        dies(ApplicationExitInfo.REASON_USER_REQUESTED, 0)
        opens()
        assertEquals("it stays like this", GlassTier.SOLID, Glass.tier)
        assertTrue("but it was said", words().none { excuse in it })
    }

    @Test fun aPickInTheSettingsTriesAgain() {
        repeat(2) { opens(); dies() }
        opens()
        phone.tap(R.id.headSettings)
        fun pick(what: String) { phone.activity.window.decorView.all().first { it.isShown && it is TextView && it.text.toString() == what }.performClick(); phone.rest(); phone.shot() }
        pick("Full")
        assertEquals(GlassTier.FULL, Glass.tier)
        assertTrue(words().any { it.startsWith("The edges bend") })
        dies()
        opens()
        assertEquals("a new count", GlassTier.FULL, Glass.tier)
        dies()
        opens()
        assertEquals("the phone still can't", GlassTier.SOLID, Glass.tier)
        assertEquals(1, words().count { excuse in it })
        phone.tap(R.id.headSettings)
        pick("Off")
        phone.rest(9000)
        pick("Auto"); pick("Off")
        assertTrue("picked by hand, it needs no excuse: ${words()}", "Nothing shows through." in words())
    }

    @Test fun aStartThatGoesWellClearsIt() {
        opens(); dies()
        opens(); phone.rest(8100)
        dies() // much later
        opens(); dies()
        opens()
        assertEquals("never twice in a row", GlassTier.FULL, Glass.tier)
    }

    /** Swiped away, killed for memory or by a battery saver, updated, stopped in Android's settings. */
    @Test fun aNormalEndIsNoDeath() {
        for ((reason, status) in listOf(ApplicationExitInfo.REASON_USER_REQUESTED to 0, ApplicationExitInfo.REASON_USER_STOPPED to 0, ApplicationExitInfo.REASON_LOW_MEMORY to 0,
            ApplicationExitInfo.REASON_SIGNALED to 9, ApplicationExitInfo.REASON_OTHER to 0, ApplicationExitInfo.REASON_PACKAGE_UPDATED to 0, ApplicationExitInfo.REASON_FREEZER to 0,
            ApplicationExitInfo.REASON_PERMISSION_CHANGE to 0, ApplicationExitInfo.REASON_EXCESSIVE_RESOURCE_USAGE to 0, ApplicationExitInfo.REASON_DEPENDENCY_DIED to 0)) {
            repeat(3) { opens(); dies(reason, status) }
            opens()
            assertEquals("reason $reason", GlassTier.FULL, Glass.tier)
            phone.close()
        }
    }

    @Test fun aNewScreenIsNoDeath() {
        opens()
        repeat(3) { phone.look(night = it % 2 == 1); phone.shot() }
        phone.close(); opens() // left with Back and opened again
        assertEquals(GlassTier.FULL, Glass.tier)
        dies(); opens()
        assertEquals(GlassTier.FULL, Glass.tier)
    }

    @Test fun everyWayToBreakDownCounts() {
        for ((reason, status) in listOf(ApplicationExitInfo.REASON_CRASH_NATIVE to 6, ApplicationExitInfo.REASON_SIGNALED to 11, ApplicationExitInfo.REASON_CRASH to 0,
            ApplicationExitInfo.REASON_ANR to 0, ApplicationExitInfo.REASON_EXIT_SELF to 1, null to 0)) {
            repeat(2) { opens(); dies(reason, status) }
            opens()
            assertEquals("reason $reason", GlassTier.SOLID, Glass.tier)
            Glass.choose(phone.app, "auto")
            phone.close(); Trial.forget()
        }
    }

    /** The app opens, but as soon as the settings come it is gone: they are where the glass is switched off. */
    @Test fun theSettingsSheetCountsByItself() {
        repeat(2) {
            opens(); phone.rest(8100)
            phone.tap(R.id.headSettings); phone.shot()
            dies()
        }
        opens()
        assertEquals(GlassTier.SOLID, Glass.tier)
    }

    // ---------- Without the app's own screen ----------

    /** How bright it is at the very edge, and further in than a plain line reaches. */
    private fun light(): Pair<Int, Int> {
        val b = phone.shot(phone.frame!!)
        fun at(dp: Int) = Color.alpha(b.getPixel(Gp.px(phone.app, dp), b.height / 2))
        return at(1) to at(11)
    }

    /** Only the Accessibility service runs, and the light around the screen is what the phone can't draw. */
    @Test fun theLightOverOtherAppsToo() {
        repeat(3) {
            Glass.settle(phone.app); phone.accessibility()
            Overlay.show("run", Overlay.Mood.WORKING, "On it"); phone.rest(1000)
            val (edge, inside) = light()
            assertTrue("there is light: $edge", edge > 150)
            if (it < 2) assertTrue("start $it, by the shader: $inside", inside > 0) else assertEquals("without it", 0, inside)
            Overlay.clear("run"); phone.rest(1000)
            dies()
        }
        assertEquals("solid", Prefs.glass(phone.app))
        repeat(30) { Engine.note("What was said over other apps, $it") }
        opens()
        assertEquals("said when the app is opened", 1, words().count { excuse in it })
        assertTrue("where it is seen: at the end of what was said", seen())
    }

    /** The library that listens for "Hey Ghost" crashes the same way, and starts with the app. */
    @Test fun heyGhostToo() {
        WakeService.hold("test")
        Prefs.saveWake(phone.app, true)
        /** Opens the app, and Android starts the service it asked for. Whether its library is used. */
        fun start(): Boolean {
            shadowOf(phone.app).grantPermissions(Manifest.permission.RECORD_AUDIO) // Robolectric gives it to one process only
            var loaded = false
            WakeService.makeSpotter = { loaded = true; object : Spotter { override fun hears(samples: FloatArray) = false; override fun close() {} } }
            opens()
            if (pid > 4000) phone.rest(8100) // so long it waits by itself, see below
            val i = generateSequence { shadowOf(phone.app).nextStartedService }.firstOrNull { it.component?.className == WakeService::class.java.name } ?: return false
            val s = Robolectric.buildService(WakeService::class.java, i).create().startCommand(0, 1)
            phone.until("the library") { loaded }
            s.destroy()
            return true
        }
        assertTrue(start())
        dies()
        assertTrue("once may be anything", start())
        dies()
        assertTrue("the third time it isn't used", !start())
        assertTrue("it is off", !Prefs.wake(phone.app))
        val why = "\"Hey Ghost\" made this app close by itself twice"
        assertEquals("and that is said: ${words()}", 1, words().count { it.startsWith(why) })
        assertTrue("where it is seen", seen(why))
        phone.picture("wake-died")
        assertEquals("the glass isn't blamed for it", GlassTier.FULL, Glass.tier)
        WakeService.release("test")
    }

    /** Both start with the app. After a start that died one waits until the other has had its time, or nobody could tell which it was. */
    @Test fun oneAfterTheOther() {
        fun waits(): Long {
            val from = SystemClock.uptimeMillis()
            var at = 0L
            thread { Trial.begin(phone.app, Trial.WAKE, last = true); at = SystemClock.uptimeMillis() }
            phone.until("its turn") { at > 0 }
            return at - from
        }
        assertTrue(waits() < 1000)
        dies()
        assertTrue(waits() in 9000..12000)
        phone.rest(8100)
        dies(ApplicationExitInfo.REASON_USER_REQUESTED, 0)
        assertTrue("only then", waits() < 1000)
    }
}
