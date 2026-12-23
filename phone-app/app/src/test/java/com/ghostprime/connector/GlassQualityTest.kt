package com.ghostprime.connector

import android.app.ActivityManager
import android.app.UiModeManager
import android.content.Intent
import android.graphics.Bitmap
import android.os.PowerManager
import android.provider.Settings
import android.view.ContextThemeWrapper
import android.view.FrameMetrics
import android.widget.FrameLayout
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.shadows.FrameMetricsBuilder

// How much of the glass is drawn: what Auto starts with, what a pick does, and how Auto finds out that a phone is too slow for it.
@RunWith(AndroidJUnit4::class)
class GlassQualityTest {
    @get:Rule val phone = Phone()

    private fun level(): GlassTier { Glass.settle(phone.app); return Glass.tier }
    private fun power(saving: Boolean) = shadowOf(phone.app.getSystemService(PowerManager::class.java)).setIsPowerSaveMode(saving)
    private fun Bitmap.sameAs(other: Bitmap, what: String) = assertTrue(what, pixels().contentEquals(other.pixels()))

    @Test fun autoStartsWithWhatThePhoneCanDo() {
        assertEquals("a good phone", GlassTier.FULL, level())
        fun lowers(why: String, to: GlassTier, on: () -> Unit, off: () -> Unit) {
            on(); assertEquals(why, to, level())
            off(); assertEquals("$why, no more", GlassTier.FULL, level())
        }
        lowers("the maker turned window blur off", GlassTier.FROSTED, { Glass.canBlur = false }, { Glass.canBlur = true })
        lowers("no shaders", GlassTier.FROSTED, { Glass.canShade = false }, { Glass.canShade = null })
        val chips = shadowOf(phone.app.getSystemService(ActivityManager::class.java))
        lowers("little memory", GlassTier.SOLID, { chips.setIsLowRamDevice(true) }, { chips.setIsLowRamDevice(false) })
        lowers("battery saver", GlassTier.SOLID, { power(true) }, { power(false) })
        val eyes = shadowOf(phone.app.getSystemService(UiModeManager::class.java))
        lowers("more contrast", GlassTier.SOLID, { eyes.setContrast(1f) }, { eyes.setContrast(.5f) })
        val set = phone.app.contentResolver
        lowers("high contrast text", GlassTier.SOLID, { Settings.Secure.putInt(set, "high_text_contrast_enabled", 1) }, { Settings.Secure.putInt(set, "high_text_contrast_enabled", 0) })
        lowers("less blur", GlassTier.SOLID, { Settings.Global.putInt(set, "disable_window_blurs", 1) }, { Settings.Global.putInt(set, "disable_window_blurs", 0) })
    }

    @Test fun aPickWinsAsFarAsThePhoneCan() {
        power(true)
        for ((word, level) in Glass.WORDS.zip(listOf(GlassTier.SOLID, GlassTier.FULL, GlassTier.FROSTED, GlassTier.SOLID))) {
            Glass.choose(phone.app, word)
            assertEquals(word, level, Glass.tier)
            assertEquals("and it is kept", word, Prefs.glass(phone.app))
        }
        Glass.canShade = false
        Glass.choose(phone.app, "full")
        assertEquals("without shaders", GlassTier.FROSTED, Glass.tier)
    }

    @Config(sdk = [30]) @Test fun android11NeverBlurs() {
        for (word in Glass.WORDS) { Glass.choose(phone.app, word); assertEquals(word, GlassTier.SOLID, Glass.tier) }
    }

    /** The page on a screen of its own, so that its frames can be judged. */
    private fun open(): Pair<android.app.Activity, GlassPage> {
        val host = FrameLayout(phone.app)
        val activity = phone.show(host)
        val page = GlassPage(ContextThemeWrapper(activity, R.style.Theme_GhostConnector))
        host.addView(page)
        phone.rest()
        return activity to page
    }

    @Test fun aChangeShowsAtOnce() {
        open()
        val full = phone.shot()
        Glass.choose(phone.app, "solid"); phone.rest(16)
        val solid = phone.shot()
        assertTrue("solid looks different", !full.pixels().contentEquals(solid.pixels()))
        Glass.choose(phone.app, "auto"); phone.rest(16)
        full.sameAs(phone.shot(), "Auto looks as before")
        power(true); phone.app.sendBroadcast(Intent(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)); phone.rest(16)
        solid.sameAs(phone.shot(), "battery saver came on")
        power(false); phone.app.sendBroadcast(Intent(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)); phone.rest(16)
        full.sameAs(phone.shot(), "battery saver went off")
    }

    @Test fun comingBackFromAndroidsSettingsIsNoticed() {
        val (activity, _) = open()
        Settings.Secure.putInt(phone.app.contentResolver, "high_text_contrast_enabled", 1)
        activity.window.decorView.run { dispatchWindowFocusChanged(false); dispatchWindowFocusChanged(true) }
        assertEquals(GlassTier.SOLID, Glass.tier)
    }

    // ---------- Too slow ----------

    private var clock = 5_000L

    /** [n] frames, one [every] so many milliseconds, that took [ms]: [own] of that for the app's work and the rest for drawing. */
    private fun frames(a: android.app.Activity, n: Int, ms: Long, own: Long = 2, every: Long = ms) = repeat(n) {
        clock += every
        val m = FrameMetricsBuilder()
        for ((metric, value) in listOf(FrameMetrics.VSYNC_TIMESTAMP to clock, FrameMetrics.DRAW_DURATION to own, FrameMetrics.COMMAND_ISSUE_DURATION to ms - own, FrameMetrics.DEADLINE to 16L)) m.setMetric(metric, value * 1_000_000)
        shadowOf(a.window).reportOnFrameMetricsAvailable(m.build())
        phone.rest(0)
    }

    @Test fun autoStepsDownWhenFramesComeLate() {
        val (a, _) = open()
        frames(a, 400, 9, every = 16)
        assertEquals("smooth", GlassTier.FULL, Glass.tier)
        frames(a, 1, 180); frames(a, 100, 9, every = 16)
        assertEquals("one hitch", GlassTier.FULL, Glass.tier)
        frames(a, 200, 40, own = 34)
        assertEquals("the app itself is busy", GlassTier.FULL, Glass.tier)
        repeat(20) { frames(a, 2, 60); clock += 2_000 }
        assertEquals("the first frames after a rest, when the chips still sleep", GlassTier.FULL, Glass.tier)

        frames(a, 25, 40) // one second of it
        assertEquals("not at once", GlassTier.FULL, Glass.tier)
        frames(a, 75, 40)
        assertEquals("four seconds", GlassTier.FROSTED, Glass.tier)
        assertEquals("the setting still says", "auto", Prefs.glass(phone.app))
        frames(a, 20, 40)
        assertEquals("the next level gets its chance", GlassTier.FROSTED, Glass.tier)
        repeat(12) { frames(a, 15, 40); clock += 2_000 }
        assertEquals("too slow whenever something moves: that adds up, with rests between it too", GlassTier.SOLID, Glass.tier)
        frames(a, 300, 40)
        assertEquals("there is nothing below", GlassTier.SOLID, Glass.tier)
    }

    @Test fun itIsRememberedForThisVersionUntilAPick() {
        Glass.stepDown(phone.app)
        assertEquals(GlassTier.FROSTED, level())
        assertEquals("after a restart", GlassTier.FROSTED, Prefs.glassAuto(phone.app))
        val kept = phone.app.getSharedPreferences(javaPrefs(), 0)
        val (version, tier) = kept.getString("glass_auto", "")!!.split(':')
        kept.edit().putString("glass_auto", "${version.toInt() - 1}:$tier").commit()
        assertEquals("a new version of the app tries again", GlassTier.FULL, level())
        Glass.stepDown(phone.app); Glass.stepDown(phone.app)
        assertEquals(GlassTier.SOLID, Glass.tier)
        Glass.choose(phone.app, "auto")
        assertEquals("picking Auto again starts over", GlassTier.FULL, Glass.tier)
        assertNull(Prefs.glassAuto(phone.app))
        Glass.choose(phone.app, "full"); Glass.stepDown(phone.app)
        assertEquals("a pick is never lowered", GlassTier.FULL, Glass.tier)
    }

    /** The file Prefs writes to. */
    private fun javaPrefs() = java.io.File(phone.app.dataDir, "shared_prefs").list()!!.first { f -> java.io.File(phone.app.dataDir, "shared_prefs/$f").readText().contains("glass_auto") }.removeSuffix(".xml")

    @Test fun onlyAutoIsJudged() {
        fun judges() = Thread.getAllStackTraces().keys.count { it.name == "glass-pace" && it.isAlive }
        phone.until("those of the tests before to leave") { judges() == 0 }
        open()
        assertEquals("one for the window", 1, judges())
        for ((word, n) in listOf("full" to 0, "auto" to 1, "solid" to 0)) {
            Glass.choose(phone.app, word)
            phone.until("$n judges at $word") { judges() == n }
        }
    }

    @Test fun thePaceIsJudgedOverSecondsOfDrawing() {
        val ms = 1_000_000L
        /** After how many ms of drawing it says "too slow", or null. */
        fun verdict(every: Long, took: Long, share: Int = 1): Long? {
            val pace = GlassPace()
            var at = 0L
            for (i in 1..2000) { at += every; if (pace.frame(at * ms, (if (i % share == 0) took else 9) * ms, 16 * ms, took * ms * 9 / 10)) return at }
            return null
        }
        assertNull("16 ms", verdict(16, 14))
        assertNull("a little over, as a slower screen would be", verdict(19, 19))
        assertNull("one late frame in four", verdict(16, 40, share = 4))
        assertTrue("half of them late: ${verdict(25, 40, share = 2)}", verdict(25, 40, share = 2)!! in 3_000..5_000)
        assertTrue("30 a second: ${verdict(33, 33)}", verdict(33, 33)!! in 3_000..4_000)
    }
}
