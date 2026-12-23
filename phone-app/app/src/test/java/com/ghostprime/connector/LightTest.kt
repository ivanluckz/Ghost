package com.ghostprime.connector

import android.graphics.Bitmap
import android.graphics.Color
import android.os.PowerManager
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf

/** The light around the screen costs as much as the setting "Liquid glass" allows, also when the app's own screen was never open. */
@RunWith(AndroidJUnit4::class)
class LightTest {
    @get:Rule val phone = Phone()
    private val app = OtherApp(phone)

    @Before fun start() { phone.accessibility(); phone.slowly() }
    @After fun end() { Glass.canShade = null }

    /** What it looks like one second after a task began, with [level] in the settings since the last time the app ran. */
    private fun light(level: String, shaders: Boolean = true, name: String? = null): Bitmap {
        Glass.canShade = if (shaders) null else false
        Prefs.saveGlass(phone.app, level)
        Overlay.show("run", Overlay.Mood.WORKING, "On it"); phone.rest(1008)
        val b = phone.shot(phone.frame!!)
        name?.let { app.look(it) }
        Overlay.clear("run"); phone.rest(1008)
        return b
    }

    /** How strong it is so many dp from the left edge, in the middle of the screen's height. */
    private fun Bitmap.at(dp: Int) = Color.alpha(getPixel(Gp.px(phone.app, dp), height / 2))
    private fun Bitmap.same(b: Bitmap) = pixels().contentEquals(b.pixels())

    @Test fun shadersOnlyWhenTheGlassIsFull() {
        val full = light("full")
        val lines = light("full", shaders = false)
        assertTrue("the shader looks different", !full.same(lines))
        assertTrue("Auto is Full here", light("auto").same(full))
        assertTrue("Frosted: lines", light("frosted").same(lines))
    }

    @Test fun nextToNothingWhenLessWorkIsWanted() {
        val off = light("solid", name = "light-off")
        assertTrue("there is light at the edge: ${off.at(1)}", off.at(1) > 150)
        assertEquals("and that is all", 0, off.at(11))
        assertTrue("the many lines reach further", light("frosted").at(11) > 0)

        val power = shadowOf(phone.app.getSystemService(PowerManager::class.java))
        power.setIsPowerSaveMode(true)
        assertTrue("battery saver", light("auto").same(off))
        power.setIsPowerSaveMode(false)
        assertTrue("no more", light("auto").at(11) > 0)

        Prefs.saveGlass(phone.app, "auto"); Glass.settle(phone.app)
        repeat(2) { Glass.stepDown(phone.app) }
        Overlay.show("run", Overlay.Mood.WORKING, "On it"); phone.rest(1008)
        assertEquals("Auto found it too much", 0, phone.shot(phone.frame!!).at(11))
        Overlay.clear("run"); phone.rest(1008)
    }

    /** That comes on by itself when the battery runs low, so in the middle of a task too, with another app on the screen. */
    @Test fun batterySaverInTheMiddleOfATask() {
        fun step(what: String): Int { Overlay.show("run", Overlay.Mood.WORKING, what); phone.rest(1008); return phone.shot(phone.frame!!).at(11) }
        assertTrue("all of it", step("Opening YouTube") > 0)
        val power = shadowOf(phone.app.getSystemService(PowerManager::class.java))
        power.setIsPowerSaveMode(true)
        assertEquals("from the next step on", 0, step("Reading the screen"))
        power.setIsPowerSaveMode(false)
        assertTrue("and back", step("Tapping a video") > 0)
        Overlay.clear("run"); phone.rest(1008)
    }
}
