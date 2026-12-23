package com.ghostprime.connector

import android.app.NotificationManager
import android.hardware.camera2.CameraCharacteristics
import android.hardware.camera2.CameraManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowCameraCharacteristics
import org.robolectric.shadows.ShadowNetworkCapabilities
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.SocketException
import java.net.SocketTimeoutException
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

// The internet goes away in the middle of a task: it waits and goes on where it was, with each of the three AIs. The
// line ends in this file, so this says nothing about how a real phone tells an app that its network is gone.
@RunWith(ParameterizedRobolectricTestRunner::class)
class InternetTest(private val who: String) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun ais() = listOf(arrayOf("gemini"), arrayOf("anthropic"), arrayOf("azure"))
    }

    @get:Rule val phone = Phone()

    private enum class Trouble { NONE, NO_INTERNET, SILENT, AI_GONE, AI_DEAF, AI_SLOW, HALF, SLOW_LINE, HANGS, LOOK_HANGS, STUCK, CRAWLS }
    @Volatile private var trouble = Trouble.NONE
    private val sent = CopyOnWriteArrayList<JSONObject>() // what reached the AI
    private val looks = CopyOnWriteArrayList<String>() // who was asked whether there is internet
    @Volatile private var tries = 0 // requests that got lost
    @Volatile private var stuck = false // the last one, on its way out
    private var onSent: (Int) -> Unit = {}

    private inner class Line(to: String) : HttpURLConnection(URL(to)) {
        private val body = ByteArrayOutputStream()
        private val check get() = requestMethod == "HEAD"
        private val cut = CountDownLatch(1)
        private fun hang() { throw if (cut.await(15, TimeUnit.SECONDS)) SocketException("Socket closed") else SocketTimeoutException("timeout") }
        private fun through() {
            if (check) looks += url.host
            else if (trouble != Trouble.NONE) tries++
            when (trouble) {
                Trouble.NONE -> {}
                Trouble.NO_INTERNET -> throw UnknownHostException("Unable to resolve host \"${url.host}\": No address associated with hostname")
                Trouble.SILENT -> if (check) throw SocketTimeoutException("failed to connect to ${url.host} after 6000ms")
                Trouble.AI_GONE -> if (url.host != "www.gstatic.com") throw java.net.ConnectException("Failed to connect to ${url.host}")
                Trouble.AI_DEAF -> if (!check) throw SocketTimeoutException("failed to connect to ${url.host} after 15000ms")
                Trouble.AI_SLOW, Trouble.HALF, Trouble.HANGS, Trouble.CRAWLS -> {}
                Trouble.STUCK -> if (check) throw SocketTimeoutException("failed to connect to ${url.host} after 20000ms")
                Trouble.SLOW_LINE -> if (if (check) connectTimeout < 12_000 else tries == 1) throw SocketTimeoutException("failed to connect to ${url.host} after ${connectTimeout}ms")
                Trouble.LOOK_HANGS -> if (check) hang() else throw UnknownHostException("Unable to resolve host \"${url.host}\"")
            }
        }
        override fun setRequestProperty(k: String, v: String) { if (check) assertFalse("a look must not carry the key", v.contains("key")) }
        override fun getOutputStream(): OutputStream {
            through()
            return object : OutputStream() {
                override fun write(b: Int) = body.write(b)
                override fun write(b: ByteArray, from: Int, n: Int) {
                    if (trouble == Trouble.STUCK) { stuck = true; cut.await(); throw SocketException("Socket closed") } // for ever, if nobody hangs up
                    val until = SystemClock.elapsedRealtime() + if (trouble == Trouble.CRAWLS) 20_000 else 0
                    while (SystemClock.elapsedRealtime() < until) if (cut.await(2, TimeUnit.MILLISECONDS)) throw SocketException("Socket closed")
                    body.write(b, from, n)
                }
            }
        }
        override fun getResponseCode(): Int {
            if (check) { through(); return if (url.host == "www.gstatic.com") 204 else 404 }
            if (trouble == Trouble.SILENT || trouble == Trouble.AI_SLOW) throw SocketTimeoutException("timeout")
            if (trouble == Trouble.HANGS) hang()
            sent += JSONObject(body.toString("UTF-8"))
            return 200
        }
        override fun getInputStream(): java.io.InputStream {
            val whole = answer(sent.size).toString()
            if (trouble != Trouble.HALF) return whole.byteInputStream().also { onSent(sent.size) }
            sent.removeAt(sent.size - 1) // it will be asked again
            trouble = Trouble.NONE
            return whole.take(whole.length / 2).byteInputStream()
        }
        override fun getErrorStream() = "{}".byteInputStream()
        override fun getHeaderField(name: String?): String? = null
        override fun connect() {}
        override fun disconnect() { cut.countDown() }
        override fun usingProxy() = false
    }

    /** The first answer turns the volume up, the second one ends the task. */
    private fun answer(n: Int): JSONObject {
        val act = n == 1
        val args = JSONObject().put("action", "volume_up")
        return when (who) {
            "gemini" -> JSONObject().put("candidates", JSONArray().put(JSONObject().put("content", JSONObject().put("parts", JSONArray().put(
                if (act) JSONObject().put("functionCall", JSONObject().put("name", "device").put("args", args)) else JSONObject().put("text", "All done."))))))
            "anthropic" -> JSONObject().put("stop_reason", if (act) "tool_use" else "end_turn").put("content", JSONArray().put(
                if (act) JSONObject().put("type", "tool_use").put("id", "t1").put("name", "device").put("input", args) else JSONObject().put("type", "text").put("text", "All done.")))
            else -> JSONObject().put("choices", JSONArray().put(JSONObject().put("finish_reason", if (act) "tool_calls" else "stop").put("message", JSONObject().put("role", "assistant").apply {
                if (act) put("content", JSONObject.NULL).put("tool_calls", JSONArray().put(JSONObject().put("id", "t1").put("type", "function").put("function", JSONObject().put("name", "device").put("arguments", args.toString()))))
                else put("content", "All done.")
            })))
        }
    }

    private val said = CopyOnWriteArrayList<String>()
    private var wasStopped = false // the last task, by the user
    private val notes = ArrayList<String>()
    private val steps = LinkedHashMap<Int, String>()
    private val face = object : Engine.Face {
        override fun answer(text: String, stopped: Boolean, failed: Boolean) { said += if (failed) "FAILED: $text" else text; wasStopped = stopped }
        override fun note(text: String) { notes += text }
        override fun step(id: Int, label: String) { steps[id] = "… $label" }
        override fun stepDone(id: Int, ok: Boolean, err: String?) { steps[id] = (if (ok) "✓ " else "✗ ") + steps[id]!!.drop(2) }
    }

    @Before fun line() {
        AiClient.open = { Line(it) }
        phone.ai(FakeAi())
        val ai = AiClient.create(who, "a-key", "m", "https://my-res.openai.azure.com/openai/v1")
        Engine.makeProvider = { _, _, _, _ -> ai }
        phone.accessibility()
        phone.otherApp("Maps", "com.maps", "Zoom in")
        Engine.attach(face)
    }

    @org.junit.After fun leave() { trouble = Trouble.NONE; Engine.detach(face) }

    private val waiting get() = steps.values.lastOrNull() == "… Waiting for the internet"
    private fun notification() = shadowOf(phone.app.getSystemService(NotificationManager::class.java)).allNotifications.map { it.extras.getString("android.title") }
    private fun last() = sent.last().toString()
    /** The words of the last thing said to the AI. */
    private fun end(b: JSONObject) = (b.optJSONArray("contents") ?: b.getJSONArray("messages")).let { it.getJSONObject(it.length() - 1) }.toString()

    @Test fun aTaskGoesOnWhereItWas() {
        onSent = { if (it == 1) trouble = Trouble.NO_INTERNET } // gone right after the first answer
        Engine.submit("Make it louder and tell me")
        phone.until("the wait") { waiting && Engine.offline }
        assertTrue("${notification()}", "Ghost-Prime is waiting for the internet" in notification())
        phone.rest(20_000)
        assertTrue("$steps $said", waiting && said.isEmpty())
        assertEquals("nothing gets through meanwhile", 1, sent.size)

        phone.otherApp("Notes", "com.notes", "New note") // you use your phone meanwhile
        trouble = Trouble.NONE
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("All done."), said)
        assertEquals("done once, and the wait ended well", listOf("✓ Volume up", "✓ Waiting for the internet"), steps.values.toList())
        assertEquals(2, sent.size)
        assertTrue(last(), Regex("there was no internet from \\d\\d:\\d\\d until now, \\d\\d:\\d\\d on ").containsMatchIn(end(sent.last())))
        assertTrue("it sees what is on the screen now", "App: com.notes" in end(sent.last()))
        assertFalse(Engine.offline)
        assertFalse("${notification()}", notification().any { it!!.startsWith("Ghost-Prime is") })
    }

    @Test fun afterALongTimeItAsksBeforeItTakesTheScreen() {
        trouble = Trouble.NO_INTERNET
        Engine.submit("Make it louder and tell me")
        phone.until("the wait") { waiting }
        phone.rest(3 * 60_000)
        trouble = Trouble.NONE
        phone.until("the question") { Engine.question != null }
        assertEquals("Go on, now that the internet is back", Engine.question!!.text)
        assertEquals("Make it louder and tell me", Engine.question!!.details)
        assertEquals("nothing is sent before the yes", 0, sent.size)
        Engine.resolve(Engine.question!!, true)
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("All done."), said)

        said.clear()
        trouble = Trouble.NO_INTERNET
        Engine.submit("Do it again")
        phone.until("the wait") { waiting }
        phone.rest(3 * 60_000)
        trouble = Trouble.NONE
        phone.until("the question") { Engine.question != null }
        Engine.resolve(Engine.question!!, false)
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("Stopped."), said)
        assertEquals(2, sent.size)
    }

    // The internet comes back in the middle of a lesson. The card, or the notification, is enough.
    @Test fun afterALongWaitItKeepsQuiet() {
        trouble = Trouble.NO_INTERNET
        Engine.submit("Make it louder and tell me")
        phone.until("the wait") { waiting }
        phone.rest(3 * 60_000)
        trouble = Trouble.NONE
        phone.until("the question") { Engine.question != null }
        assertNull(phone.aloud())
        Engine.resolve(Engine.question!!, true) // you are there again
        phone.until("the end") { said.isNotEmpty() }
        assertEquals("All done.", phone.aloud())

        trouble = Trouble.NO_INTERNET
        Engine.submit("Do it again")
        phone.until("the wait") { waiting }
        phone.rest(20_000)
        trouble = Trouble.NONE
        phone.until("the end") { said.size == 2 }
        assertEquals("a short one changes nothing", "All done.", phone.aloud())
    }

    // Whoever doesn't want their screen taken now doesn't want the next task on it either.
    @Test fun aNoAfterTheWaitIsAStop() {
        trouble = Trouble.NO_INTERNET
        Engine.submit("Make it louder and tell me")
        phone.until("the wait") { waiting }
        Engine.submit("Open the maps")
        phone.rest(3 * 60_000)
        trouble = Trouble.NONE
        phone.until("the question") { Engine.question != null }
        assertEquals(listOf("Open the maps"), Engine.queue)
        Engine.resolve(Engine.question!!, false)
        phone.until("the end") { said.isNotEmpty() }
        phone.rest(5000)
        assertEquals("not Done, and nothing after it", listOf("Stopped."), said)
        assertTrue(wasStopped)
        assertTrue("${Engine.queue}", Engine.queue.isEmpty() && !Engine.running)
        assertEquals(0, sent.size)

        // What is asked for after a Stop isn't part of it.
        said.clear()
        trouble = Trouble.NO_INTERNET
        Engine.submit("Make it louder and tell me")
        phone.until("the wait") { waiting }
        phone.rest(3 * 60_000)
        trouble = Trouble.NONE
        phone.until("the question") { Engine.question != null }
        Engine.stopAll()
        Engine.submit("Something else")
        phone.until("the end") { said.size == 2 }
        assertEquals(listOf("Stopped.", "All done."), said)
    }

    // Hours later, in the middle of the night, is not when anybody wants their flashlight on.
    @Test fun aSwitchDoesNotWaitWithTheTask() {
        val cameras = shadowOf(phone.app.getSystemService(CameraManager::class.java))
        cameras.addCamera("0", ShadowCameraCharacteristics.newCameraCharacteristics().also { shadowOf(it).set(CameraCharacteristics.FLASH_INFO_AVAILABLE, true) })
        trouble = Trouble.NO_INTERNET
        Engine.submit("Make it louder and tell me")
        phone.until("the wait") { waiting && Engine.offline }
        assertTrue(Engine.submit("flashlight on please"))
        assertTrue("at once", cameras.getTorchMode("0"))
        assertTrue("and the task still waits: ${Engine.queue}", Engine.offline && Engine.queue.isEmpty())
        Engine.heard("flashlight off")
        assertFalse(cameras.getTorchMode("0"))
        assertEquals(listOf("Flashlight on please: Done.", "Flashlight off: Done."), notes)

        Engine.submit("Play some music") // this needs the AI
        assertEquals(listOf("Play some music"), Engine.queue)
        trouble = Trouble.NONE
        phone.until("the end") { said.size == 2 }
        assertEquals(listOf("All done.", "All done."), said)
    }

    @Test fun stopEndsTheWait() {
        trouble = Trouble.NO_INTERNET
        Engine.submit("Make it louder and tell me")
        phone.until("the wait") { waiting }
        Engine.stopAll()
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("Stopped."), said)
        assertEquals(listOf("✗ Waiting for the internet"), steps.values.toList())
        trouble = Trouble.NONE
        phone.rest(120_000)
        assertEquals("nothing goes out later", 0, sent.size)
        assertFalse(Engine.offline)
    }

    @Test fun stopDoesNotWaitForAnAnswer() {
        for (t in listOf(Trouble.HANGS, Trouble.LOOK_HANGS)) {
            said.clear(); steps.clear(); tries = 0
            trouble = t
            Engine.submit("Make it louder and tell me")
            phone.until("the request") { tries == 1 }
            if (t == Trouble.LOOK_HANGS) phone.until("the look") { looks.isNotEmpty() }
            phone.rest()
            assertTrue("$t: $said", said.isEmpty())
            val from = System.nanoTime()
            Engine.stopAll()
            phone.until("the end") { said.isNotEmpty() }
            assertEquals("$t", listOf("Stopped."), said)
            assertTrue("$t: ${(System.nanoTime() - from) / 1_000_000} ms", System.nanoTime() - from < 5_000_000_000)
            assertEquals("$t: $steps", 0, steps.size)
        }
        // What was asked is still known, and the next message gets through.
        said.clear()
        trouble = Trouble.NONE
        Engine.submit("Go on after all")
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("All done."), said)
        assertTrue(last(), "Make it louder" in last() && "Go on after all" in last())
    }

    @Test fun aSlowLineIsNotNone() {
        trouble = Trouble.SLOW_LINE
        Engine.submit("Make it louder and tell me")
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("All done."), said)
        assertEquals("no waiting for the internet", listOf("✓ Volume up"), steps.values.toList())
    }

    @Test fun aLineThatDiesWithoutAWordIsNoticed() {
        trouble = Trouble.SILENT // 90 seconds without an answer, and nobody else answers either
        Engine.submit("Make it louder and tell me")
        phone.until("the wait") { waiting }
        trouble = Trouble.NONE
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("All done."), said)
    }

    // Android sets no limit for sending. With one bar, a request with a picture in it could stand there for a quarter of an hour.
    @Test fun anUploadThatIsStuckIsNoticed() {
        trouble = Trouble.STUCK
        Engine.submit("Make it louder and tell me")
        phone.until("the upload") { stuck }
        phone.rest(50_000)
        assertTrue("$steps $said", steps.isEmpty() && said.isEmpty())
        phone.rest(15_000)
        phone.until("the wait") { waiting }
        trouble = Trouble.NONE
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("All done."), said)
        assertEquals(1, tries)
    }

    @Test fun anUploadThatCrawlsGetsThrough() {
        trouble = Trouble.CRAWLS
        onSent = { trouble = Trouble.NONE } // the next one is quick again
        Engine.submit("Make it louder and tell me. " + "This is a long story. ".repeat(1000))
        phone.until("the upload") { tries == 1 }
        val from = SystemClock.elapsedRealtime()
        while (sent.isEmpty() && SystemClock.elapsedRealtime() - from < 600_000) { phone.rest(1000); Thread.sleep(10) }
        assertTrue("${SystemClock.elapsedRealtime() - from} ms", SystemClock.elapsedRealtime() - from > 80_000)
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("All done."), said)
        assertEquals("in one go", 1, tries)
        assertTrue(last(), last().split("This is a long story.").size == 1001)
    }

    @Test fun whenOnlyTheAiIsGoneItSaysSo() {
        for (t in listOf(Trouble.AI_GONE, Trouble.AI_DEAF)) {
            said.clear(); tries = 0
            trouble = t
            Engine.submit("Make it louder and tell me")
            phone.until("the end") { said.isNotEmpty() }
            assertEquals(1, said.size)
            assertTrue("$t: $said", said[0].startsWith("FAILED: ") && Regex("couldn't reach", RegexOption.IGNORE_CASE).containsMatchIn(said[0]))
            assertEquals("asked twice, a second apart", 2, tries)
            assertTrue("$steps", steps.isEmpty())
        }

        said.clear(); tries = 0
        trouble = Trouble.AI_SLOW
        Engine.submit("Make it louder and tell me")
        phone.until("the end") { said.isNotEmpty() }
        assertTrue("$said", said[0].startsWith("FAILED: ") && "didn't answer within 90 seconds" in said[0])
        assertEquals("not made to wait another 90 seconds", 1, tries)
        // It had arrived, so Azure bills it: about four characters a token.
        assertEquals("$who ${AzureMeter.used(phone.app)}", who == "azure", AzureMeter.used(phone.app) > 1000)
    }

    @Test fun halfAnAnswerIsNotTheEnd() {
        trouble = Trouble.HALF
        Engine.submit("Make it louder and tell me")
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("All done."), said)
        assertEquals("asked again, and done once", listOf("✓ Volume up"), steps.values.toList())
        assertEquals(1, tries)
    }

    @Test fun aBreakOfAMomentIsNotWorthAWord() {
        trouble = Trouble.AI_GONE
        Engine.submit("Make it louder and tell me")
        phone.until("the first try") { tries == 1 }
        trouble = Trouble.NONE
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("All done."), said)
        assertEquals(listOf("✓ Volume up"), steps.values.toList())
        assertFalse("and nothing about it to the AI", "no internet" in last())
    }

    @Test fun aLockedPhoneAnswersAtOnce() {
        trouble = Trouble.NO_INTERNET
        val ui = object : PhoneAgent.Ui {
            override fun step(label: String): (Boolean, String?) -> Unit = { _, _ -> }
            override fun approve(action: String, details: String) = false
            override fun ask(question: String) = ""
        }
        val e = runCatching { PhoneAgent(phone.app, AiClient.create(who, "a-key", "m", "https://my-res.openai.azure.com/openai/v1"), ui, locked = true).run("What is the capital of Rwanda?") }.exceptionOrNull()
        assertTrue("$e", e is IOException)
        assertEquals("There's no internet right now.", e!!.message)
    }

    @Test fun androidSaysWhenItIsBack() {
        trouble = Trouble.NO_INTERNET
        val cm = phone.app.getSystemService(ConnectivityManager::class.java)
        var back: Boolean? = null
        val t = kotlin.concurrent.thread { back = Internet.await(phone.app, "https://ai.example/v1/x") { false } }
        phone.until("its ears") { shadowOf(cm).networkCallbacks.isNotEmpty() }
        val before = looks.size
        val ear = shadowOf(cm).networkCallbacks.single()
        val net: Network = org.robolectric.shadows.ShadowNetwork.newInstance(7)
        fun can(validated: Boolean) = ShadowNetworkCapabilities.newInstance().also { if (validated) shadowOf(it).addCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) }
        trouble = Trouble.NONE
        ear.onAvailable(net)
        ear.onCapabilitiesChanged(net, can(false)) // Wi-Fi, but does it lead anywhere?
        Thread.sleep(700)
        assertNull("connected isn't enough", back)
        assertEquals(before, looks.size)
        ear.onCapabilitiesChanged(net, can(true))
        t.join(5000)
        assertEquals(true, back)
        assertEquals("it stops listening", 0, shadowOf(cm).networkCallbacks.size)
        assertTrue("$looks", looks.size > before)
    }

    @Test fun aNetworkThatBlocksGoogleIsNoReasonToWait() {
        assertTrue(Internet.works("https://ai.example/v1/x"))
        AiClient.open = { if ("gstatic" !in it) throw IOException("blocked") else Line(it) }
        assertTrue("Google's address alone is enough", Internet.works("https://ai.example/v1/x"))
        phone.until("the looks before this to end") { Thread.getAllStackTraces().keys.none { it.name == "look" } } // one answer is enough, so the other can come later
        looks.clear()
        AiClient.open = { if ("gstatic" in it) throw IOException("blocked") else Line(it) }
        assertTrue(Internet.works("https://ai.example/v1/x?key=1"))
        assertEquals("only the AI's front door", listOf("ai.example"), looks)
    }
}
