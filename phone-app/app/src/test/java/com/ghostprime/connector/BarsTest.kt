package com.ghostprime.connector

import android.Manifest
import android.content.Intent
import android.graphics.Insets
import android.graphics.Rect
import android.os.Build
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets.Type
import android.widget.EditText
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config

// The app draws behind the system bars: Android 15 and later insist on it, older ones do it because Gp.edgeToEdge asks.
// Nothing you read or tap may end up under a bar, a camera cutout or the keyboard. Checked on the oldest Android the app
// runs on and on the one it targets.
@RunWith(AndroidJUnit4::class)
@Config(sdk = [30, 36])
class BarsTest {
    @get:Rule val phone = Phone()

    private fun px(dp: Int) = Gp.px(phone.app, dp)
    private fun clear(free: Rect) = assertEquals(emptyList<String>(), phone.activity.window.decorView.covered(free))

    @Test fun everyTabIsClearOfTheBars() {
        phone.bars(gestures = false)
        phone.open()
        val free = phone.free()
        assertTrue("the tall bar, with three buttons", phone.activity.window.decorView.height - free.bottom >= px(48))
        phone.picture("three-buttons-android-${Build.VERSION.RELEASE}")
        for (tab in listOf(R.id.tabAssistant, R.id.tabConnection, R.id.tabControl)) { phone.tap(tab); clear(free) }
    }

    @Test fun theBoxSitsOnTheKeyboard() {
        phone.open()
        for ((tab, pane) in listOf(R.id.tabAssistant to R.id.assistantPane, R.id.tabControl to R.id.controlPane)) {
            phone.tap(tab)
            val free = phone.covers(Type.ime(), Insets.of(0, 0, 0, px(320)))
            clear(free)
            val box = phone.activity.findViewById<View>(pane).all().filterIsInstance<EditText>().last { it.isShown }.place()
            assertTrue("the box ($box) is right above the keyboard (${free.bottom})", free.bottom - box.bottom in 0..px(40))
        }
    }

    @Config(qualifiers = "+land") // the camera is then at the side
    @Test fun aCutoutAtTheSideIsKeptClear() {
        phone.open()
        clear(phone.covers(Type.displayCutout(), Insets.of(px(40), 0, 0, 0)))
    }

    @Test fun theLockScreenAnswerIsClearOfTheBars() {
        // "Hey Ghost" runs, but listens to nothing: somebody else holds the microphone.
        val real = WakeService.makeSpotter
        WakeService.hold("test")
        WakeService.makeSpotter = { object : Spotter { override fun hears(samples: FloatArray) = false; override fun close() {} } }
        shadowOf(phone.app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val wake = Robolectric.buildService(WakeService::class.java, Intent().putExtra("fromApp", true)).create().startCommand(0, 1)
        try {
            ActivityScenario.launch(WakeActivity::class.java).use { s ->
                s.onActivity { a ->
                    wake.get().onScene!!(WakeService.Scene("Unlock to go on", "I need your fingerprint or PIN for that.", unlock = true))
                    phone.rest()
                    val root = a.findViewById<ViewGroup>(android.R.id.content).getChildAt(0)
                    assertEquals("the space above", px(32) + px(24), root.paddingTop)
                    assertEquals("the space below", px(32) + px(24), root.paddingBottom)
                }
            }
        } finally {
            wake.destroy()
            WakeService.release("test")
            WakeService.makeSpotter = real
        }
    }
}
