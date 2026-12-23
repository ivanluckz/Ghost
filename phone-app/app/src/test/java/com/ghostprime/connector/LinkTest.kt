package com.ghostprime.connector

import android.accessibilityservice.AccessibilityService
import android.app.NotificationManager
import android.app.Service
import android.content.ContextWrapper
import android.content.Intent
import android.graphics.BitmapFactory
import android.media.projection.MediaProjection
import android.media.projection.MediaProjectionConfig
import android.net.ConnectivityManager
import android.net.LinkAddress
import android.net.LinkProperties
import android.net.Network
import android.net.NetworkCapabilities
import android.os.PowerManager
import android.provider.Settings
import android.util.Base64
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.shadows.ShadowNetwork
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.io.IOException
import java.net.InetAddress
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

// The link to the laptop runs for days, on a phone that restarts, saves its battery and leaves the house. It has to come back by
// itself, be quiet where no laptop is, and say what it is doing.
@RunWith(AndroidJUnit4::class)
class LinkTest {
    @get:Rule val phone = Phone()

    /** A laptop that wants something of the phone. */
    private class AskingLaptop : FakeLaptop(emptyList()) {
        val commands = LinkedBlockingQueue<JSONObject>()
        val results = CopyOnWriteArrayList<JSONObject>()
        /** How many of the commands the phone has fetched. */
        @Volatile var fetched = 0
        override fun reply(asked: String, said: JSONObject?) = when {
            asked.startsWith("GET /poll?") -> commands.poll(200, TimeUnit.MILLISECONDS)?.also { fetched++ } ?: JSONObject()
            asked == "POST /result" -> JSONObject().put("ok", true).also { results += said!! }
            else -> super.reply(asked, said)
        }
    }

    private val shown get() = shadowOf(phone.app.getSystemService(NotificationManager::class.java))
    private fun titles() = shown.allNotifications.map { it.extras.getString("android.title") }
    /** What the link's own notification says. */
    private fun says() = shown.getNotification(1001)?.extras?.getString("android.text")
    private fun started() = generateSequence { shadowOf(phone.app).nextStartedService }.map { it.component!!.shortClassName }.toList()

    /** The link runs, until [work] is done. */
    private fun <T> linked(work: (ServiceController<BridgeService>) -> T): T {
        val link = Robolectric.buildService(BridgeService::class.java).create().startCommand(0, 1)
        try { return work(link) } finally { link.destroy() }
    }

    // ---------- Networks. The pretend phone knows them, but nothing really goes over them. ----------

    private val net get() = shadowOf(phone.app.getSystemService(ConnectivityManager::class.java))
    private var made = 700

    /** The phone gets into another network, with this address of its own. */
    private fun joins(transport: Int, own: String): Network {
        val n = ShadowNetwork.newInstance(made++)
        net.addNetwork(n, null)
        net.setNetworkCapabilities(n, ShadowNetworkCapabilities.newInstance().also { shadowOf(it).addTransportType(transport) })
        net.setLinkProperties(n, LinkProperties().apply { setLinkAddresses(listOf(LinkAddress::class.java.getConstructor(String::class.java).newInstance(own))) })
        return n
    }

    /** Nobody is there. Every try is counted, and how long the link wants to wait after it. Only a minute is waited for, from the eleventh wait on. */
    private val tries = AtomicInteger()
    private val waits = CopyOnWriteArrayList<Long>()
    private fun nobodyThere() {
        Line.open = { _, _ -> tries.incrementAndGet(); throw IOException("nobody is there") }
        BridgeService.pause = { ms -> waits += ms; if (ms == 60_000L && waits.size > 10) pause(ms) else { Thread.sleep(5); false } }
    }
    private val open = Line.open
    private val pause = BridgeService.pause
    @After fun back() { Line.open = open; BridgeService.pause = pause }

    @Test fun theLongerNobodyAnswersTheLessItKnocks() {
        Prefs.save(phone.app, "127.0.0.1", 8731, "test")
        Prefs.saveLink(phone.app, true)
        nobodyThere()
        linked {
            phone.until("the long wait") { waits.size == 11 }
            assertEquals(listOf(1500L, 3000L, 6000L, 12_000L, 24_000L, 48_000L, 60_000L, 60_000L, 60_000L, 60_000L, 60_000L), waits)
            net.networkCallbacks.single().onAvailable(ShadowNetwork.newInstance(7))
            phone.until("a try because of the new Wi-Fi") { waits.size > 11 }
            assertEquals("and from there on it is eager again", 1500L, waits[11])
            phone.until("the long wait") { waits.last() == 60_000L }
            phone.open()
            phone.until("a try because the app was opened") { waits.last() < 60_000L }
            phone.until("a few more") { waits.takeLast(3) == listOf(3000L, 3000L, 3000L) } // whoever looks at the word "Connecting" doesn't wait a minute
        }
        assertEquals("it stops listening", 0, net.networkCallbacks.size)
    }

    @Test fun withoutTheLaptopsWifiItIsQuiet() {
        net.clearAllNetworks()
        joins(NetworkCapabilities.TRANSPORT_CELLULAR, "10.64.3.9/29")
        Prefs.save(phone.app, "192.168.77.5", 8731, "test")
        nobodyThere()
        linked {
            phone.until("the long wait") { waits.size == 11 }
            assertEquals("one try, and then it only looks at the phone's own networks", 1 to List(11) { 60_000L }, tries.get() to waits)
            phone.until("the words") { says() == "Waiting for your laptop's Wi-Fi" }
            assertTrue(BridgeService.lastError, "connects by itself when you're back" in BridgeService.lastError)
            net.networkCallbacks.single().onAvailable(joins(NetworkCapabilities.TRANSPORT_WIFI, "192.168.77.23/24"))
            phone.until("the way home") { tries.get() > 1 && 1500L in waits }
        }
    }

    @Test fun whatCountsAsAway() {
        net.clearAllNetworks()
        fun away(host: String, vararg own: Pair<String, Int>): Boolean {
            Prefs.save(phone.app, host, 8731, "test")
            return Line.away(phone.app) { own.map { (address, bits) -> InetAddress.getByName(address) to bits } }
        }
        assertTrue("no network at all", away("192.168.1.5"))
        joins(NetworkCapabilities.TRANSPORT_CELLULAR, "10.64.3.9/29")
        for (home in listOf("192.168.1.5", "10.0.0.7", "172.20.10.2")) assertTrue(home, away(home, "10.64.3.9" to 29, "127.0.0.1" to 8))
        assertFalse("on the phone's own hotspot", away("192.168.43.57", "10.64.3.9" to 29, "192.168.43.1" to 24))
        for (anywhere in listOf("127.0.0.1", "100.101.102.103", "8.8.8.8", "laptop.local", "")) assertFalse(anywhere, away(anywhere))
        joins(NetworkCapabilities.TRANSPORT_WIFI, "10.1.2.3/16")
        assertFalse("another part of a large network", away("10.2.0.9"))
    }

    @Test fun aWifiWithoutInternetStillLeadsToTheLaptop() {
        net.clearAllNetworks() // Android's own choice is mobile data: the Wi-Fi was looked at and has no internet
        joins(NetworkCapabilities.TRANSPORT_CELLULAR, "10.64.3.9/29")
        fun way(host: String): Network? { Prefs.save(phone.app, host, 8731, "test"); return Line.way(phone.app) }
        assertNull("mobile data only", way("192.168.1.5"))
        val wifi = joins(NetworkCapabilities.TRANSPORT_WIFI, "192.168.1.23/24")
        assertEquals(wifi, way("192.168.1.5"))
        for (elsewhere in listOf("10.9.8.7", "192.168.2.5", "10.64.3.10", "8.8.8.8", "laptop.local", "laptop", "127.0.0.1", ""))
            assertNull("$elsewhere is left to Android", way(elsewhere))
        val cable = joins(NetworkCapabilities.TRANSPORT_ETHERNET, "10.9.0.2/16")
        assertEquals(cable, way("10.9.8.7"))
        // And the requests take it.
        val ways = CopyOnWriteArrayList<Network?>()
        Line.open = { way, _ -> ways += way; throw IOException("not here") }
        for (host in listOf("192.168.1.5", "laptop.local")) { Prefs.save(phone.app, host, 8731, "test"); runCatching { LaptopApi.chat(phone.app, -1) } }
        assertEquals(listOf(wifi, null), ways)
    }

    // ---------- What the laptop sees ----------

    @Test fun theLaptopSeesTheScreenWithoutAGrant() {
        fun answer() = runCatching { CommandExecutor.execute(phone.app, "screenshot", JSONObject()).toString() }.getOrElse { it.message!! }
        assertTrue(answer(), "turn on Accessibility" in answer())
        // The pretend phone can't hand out a picture of its screen. That it says why it doesn't shows who was asked.
        shadowOf(phone.accessibility() as AccessibilityService).setTakeScreenshotErrorCode(AccessibilityService.ERROR_TAKE_SCREENSHOT_SECURE_WINDOW)
        assertEquals("This app doesn't allow screenshots.", answer())
        assertTrue(CommandExecutor.execute(phone.app, "info", JSONObject()).getBoolean("screen"))
        phone.open()
        assertEquals("Not needed while Accessibility is on", phone.activity.findViewById<TextView>(R.id.screenStatus).text.toString())

        val screen = phone.shot()
        val sent = CommandExecutor.picture(screen)
        val (kind, data) = sent.getString("image").split(',')
        assertEquals("data:image/png;base64", kind)
        assertTrue("pixel by pixel", Base64.decode(data, Base64.DEFAULT).let { BitmapFactory.decodeByteArray(it, 0, it.size) }.sameAs(screen))
        assertEquals(screen.width to screen.height, sent.getInt("w") to sent.getInt("h"))
    }

    @Test fun aScreenCaptureThatAndroidEndedIsNotLeftStanding() {
        val capture = Robolectric.buildService(ScreenCaptureService::class.java).create().startCommand(0, 1)
        assertFalse(shadowOf(capture.get() as Service).isStoppedBySelf)
        // The phone locks, or somebody taps "Stop sharing".
        val end = ScreenCaptureService::class.java.getDeclaredField("onProjectionStop").apply { isAccessible = true }.get(capture.get()) as MediaProjection.Callback
        end.onStop()
        assertTrue("its notification would go on saying \"Screen capture ready\"", shadowOf(capture.get() as Service).isStoppedBySelf)
        capture.destroy()
        assertNull(ScreenCaptureService.instance)
    }

    @Test fun theScreenCaptureIsForTheWholeScreen() {
        phone.open()
        phone.tap(R.id.screen)
        val asked = shadowOf(phone.activity).nextStartedActivityForResult.intent
        assertEquals(MediaProjectionConfig.createConfigForDefaultDisplay(), asked.getParcelableExtra("android.media.projection.extra.EXTRA_MEDIA_PROJECTION_CONFIG", MediaProjectionConfig::class.java))
    }

    @Test fun aResultThatGotLostIsSentAgain() = AskingLaptop().use { laptop ->
        phone.pair(laptop)
        var lost = 0
        Line.open = { way, to -> if (laptop.fetched == 1 && lost < 2) { lost++; throw IOException("the Wi-Fi is gone for a moment") } else open(way, to) }
        laptop.commands += JSONObject().put("id", "7").put("cmd", "info")
        linked {
            phone.until("the result") { laptop.results.isNotEmpty() }
            assertEquals("7", laptop.results.single().getString("id"))
            assertEquals(2, lost)
            assertTrue("it was never out of touch, so nothing blinks", says() == "Connected to your laptop")
            laptop.commands += JSONObject().put("id", "8").put("cmd", "info")
            phone.until("the next one") { laptop.results.size == 2 }
        }
    }

    @Test fun itComesBackAfterARestartOrAnUpdate() {
        for (what in listOf(Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED)) {
            Prefs.save(phone.app, "192.168.1.20", 8731, "test")
            Prefs.saveLink(phone.app, false)
            BootReceiver().onReceive(phone.app, Intent(what))
            assertEquals("it was off before", emptyList<String>(), started())
            Prefs.saveLink(phone.app, true)
            BootReceiver().onReceive(phone.app, Intent(what))
            assertEquals(what, listOf(".BridgeService"), started())
            Prefs.save(phone.app, "", 8731, "test")
            BootReceiver().onReceive(phone.app, Intent(what))
            assertEquals("no laptop to link to", emptyList<String>(), started())
        }
        assertFalse("${titles()}", "The link to your laptop is off" in titles())
    }

    @Test fun whenAndroidSaysNoOneTapIsEnough() {
        Prefs.save(phone.app, "192.168.1.20", 8731, "test")
        Prefs.saveLink(phone.app, true)
        val strict = object : ContextWrapper(phone.app) { override fun startForegroundService(i: Intent) = throw IllegalStateException("not from the background") }
        BootReceiver().onReceive(strict, Intent(Intent.ACTION_BOOT_COMPLETED))
        val ask = shown.allNotifications.single { it.extras.getString("android.title") == "The link to your laptop is off" }
        assertEquals("Tap to turn it back on", ask.extras.getString("android.text"))
        assertEquals("a tap opens the app", MainActivity::class.java.name, shadowOf(ask.contentIntent).savedIntent.component!!.className)
        phone.open()
        assertEquals("and that starts it", listOf(".BridgeService"), started())
        linked { assertFalse("${titles()}", "The link to your laptop is off" in titles()) }
    }

    @Test fun startIsForGoodUntilStop() {
        phone.open()
        val battery = shadowOf(phone.app.getSystemService(PowerManager::class.java))
        fun asked() = generateSequence { shadowOf(phone.activity).nextStartedActivity }.map { it.action }.toList()
        phone.activity.findViewById<TextView>(R.id.host).text = "192.168.1.20"
        phone.tap(R.id.start)
        assertEquals(listOf(".BridgeService"), started())
        assertTrue("it is wanted now", Prefs.link(phone.app))
        assertEquals("a battery saver must leave it alone", listOf(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS), asked().filter { "PERMISSIONS" !in it!! })
        phone.leave(); phone.comeBack()
        assertEquals("the app brings it back when something has ended it", listOf(".BridgeService"), started())
        phone.tap(R.id.stop)
        assertFalse(Prefs.link(phone.app))
        phone.leave(); phone.comeBack()
        assertEquals("off means off", emptyList<String>(), started())
        battery.setIgnoringBatteryOptimizations(phone.app.packageName, true)
        phone.tap(R.id.start)
        assertEquals("asked once is enough", emptyList<String>(), asked().filter { "PERMISSIONS" !in it!! })
    }

    @Test fun theNotificationSaysWhatItIsDoing() = AskingLaptop().use { laptop ->
        phone.pair(laptop)
        linked {
            assertEquals("not \"Connected\" before the laptop has answered", "Looking for your laptop", says())
            assertEquals("a tap opens the app", MainActivity::class.java.name, shadowOf(shown.getNotification(1001).contentIntent).savedIntent.component!!.className)
            phone.until("the laptop's answer") { says() == "Connected to your laptop" }
            laptop.instead = 403 to """{"line":1,"error":"another token"}""".toByteArray()
            phone.until("the refusal") { says() == "Pair with your laptop again" }
            laptop.instead = null
            phone.until("the answer") { says() == "Connected to your laptop" }
            laptop.close()
            phone.until("the end of the laptop") { says() == "Looking for your laptop" }
        }
        phone.rest()
        assertNull("nothing is left when it has stopped", shown.getNotification(1001))
    }
}
