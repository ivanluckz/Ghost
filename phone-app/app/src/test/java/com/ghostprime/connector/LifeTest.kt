package com.ghostprime.connector

import android.app.Service
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.view.View
import android.view.ViewGroup
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf

// What Android asks of an app while it runs: services of the right type, and nothing left behind by a screen that has gone.
@RunWith(AndroidJUnit4::class)
class LifeTest {
    @get:Rule val phone = Phone()

    @Test fun everyForegroundServiceMayRunAsWhatItSays() {
        val info = phone.app.packageManager.getPackageInfo(phone.app.packageName, PackageManager.GET_SERVICES or PackageManager.GET_PERMISSIONS)
        val types = info.services!!.filter { it.foregroundServiceType != 0 }.associate { it.name.substringAfterLast('.') to it.foregroundServiceType }
        assertEquals(mapOf(
            "BridgeService" to ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE, // no time limit; "dataSync" is cut off after 6 hours a day
            "ScreenCaptureService" to ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION,
            "WakeService" to ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE), types)
        val may = info.requestedPermissions!!.map { it.substringAfterLast('.') }
        for (p in listOf("FOREGROUND_SERVICE", "FOREGROUND_SERVICE_CONNECTED_DEVICE", "CHANGE_NETWORK_STATE", "FOREGROUND_SERVICE_MEDIA_PROJECTION", "FOREGROUND_SERVICE_MICROPHONE"))
            assertTrue("$p is not in $may", p in may)
    }

    @Test fun theLaptopLinkStartsAsAConnectedDevice() {
        val link = Robolectric.buildService(BridgeService::class.java).create().startCommand(0, 1)
        assertEquals(ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE, link.get().foregroundServiceType)
        assertTrue(BridgeService.active)
        link.destroy()
    }

    @Test fun theLaptopLinkStaysOffWhenAndroidRefusesIt() {
        val link = Robolectric.buildService(BridgeService::class.java).create()
        shadowOf(link.get() as Service).setThrowInStartForeground(IllegalStateException("not from the background"))
        assertEquals(Service.START_NOT_STICKY, link.get().onStartCommand(null, 0, 1))
        assertTrue(shadowOf(link.get() as Service).isStoppedBySelf)
        assertTrue(!BridgeService.active)
        val asks = shadowOf(phone.app.getSystemService(android.app.NotificationManager::class.java)).allNotifications.map { it.extras.getString("android.title") }
        assertTrue("it says so: $asks", "The link to your laptop is off" in asks)
        link.destroy()
    }

    @Test fun aScreenTakesItsAnimationsWithIt() = FakeLaptop(emptyList(), asks = listOf("Restart now?" to "")).use { laptop ->
        phone.ai(FakeAi(Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.accessibility()
        phone.pair(laptop)
        phone.open()
        phone.until("the laptop's card") { (phone.activity.findViewById<View>(R.id.confirmList) as ViewGroup).childCount == 1 }
        Engine.submit("Send it")
        phone.until("the approval card") { Engine.question != null }
        phone.rest()
        val moving = Motion.loops.size
        assertTrue("$moving things move: the mark, the orbit, the dot, the step and two cards", moving == 6)

        phone.look(night = false) // a new screen in the new colours, and it shows the same open question
        assertTrue("${Motion.loops.size} things move, of which some on a screen that is gone", Motion.loops.size <= moving)
        phone.close()
        assertEquals("nothing moves on a closed screen", 0, Motion.loops.size)
    }

    @Test fun nothingTurnsWhileTheAgentIsInAnotherApp() {
        phone.ai(FakeAi(Turn("", listOf(use("request_approval", "action" to "Send it")))))
        phone.accessibility()
        phone.open()
        phone.slowly()
        phone.leave()
        fun turning() = Motion.loops.count { it.isStarted && !it.isPaused }
        Engine.submit("Send it") // said to the floating ghost
        phone.until("the approval card") { Engine.question != null }
        phone.rest(320)
        assertEquals("for nobody", 0, turning())
        phone.comeBack()
        assertTrue("${turning()} things turn: the orbit, the step, the card's ring and the dot", turning() == 4)
    }
}
