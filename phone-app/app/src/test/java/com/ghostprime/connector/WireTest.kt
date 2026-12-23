package com.ghostprime.connector

import android.os.SystemClock
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.annotation.Config
import java.net.HttpURLConnection
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.net.URL
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.LinkedBlockingQueue
import kotlin.concurrent.thread

// How a request to an AI goes out, with Android's own HTTP code (its framework has it, and a test would get Java's otherwise) and a
// server on this computer. The other tests put an end to the line in AiClient.open instead.
@Config(sdk = [30, 36])
@RunWith(AndroidJUnit4::class)
class WireTest {
    @get:Rule val phone = Phone()

    private class Answer(val code: Int, val json: String = "{}", val header: String = "X: y")
    private val answers = LinkedBlockingQueue<Answer>()
    private val door = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
    private val guests = CopyOnWriteArrayList<Socket>()
    private val got = CopyOnWriteArrayList<Int>() // how much came with each request

    @Before fun serve() {
        AiClient.open = { to ->
            val android = Class.forName("com.android.okhttp.HttpHandler")
            val handler = android.getDeclaredConstructor().apply { isAccessible = true }.newInstance()
            android.getDeclaredMethod("openConnection", URL::class.java).apply { isAccessible = true }.invoke(handler, URL(to)) as HttpURLConnection
        }
        inTheBack { while (true) { val s = door.accept(); guests += s; inTheBack { answer(s) } } }
    }

    @After fun close() { door.close(); guests.forEach { it.close() } }

    /** On its own thread, until close() hangs up on everyone. */
    private fun inTheBack(work: () -> Unit) { thread(isDaemon = true) { runCatching(work) } }

    private fun answer(s: Socket) {
        val from = s.getInputStream()
        while (true) {
            val head = StringBuilder()
            while (!head.endsWith("\r\n\r\n")) head.append(from.read().also { if (it < 0) return }.toChar())
            val a = answers.take() // only now is the rest read
            got += from.readNBytes(Regex("Content-Length: *(\\d+)", RegexOption.IGNORE_CASE).find(head)!!.groupValues[1].toInt()).size
            s.getOutputStream().write("HTTP/1.1 ${a.code} So\r\nContent-Length: ${a.json.length}\r\n${a.header}\r\n\r\n${a.json}".toByteArray())
        }
    }

    /** One request of [kb] KB, off the screen's thread as the app does it. [pace]: how much time goes by for every 10 ms of ours. */
    private fun ask(kb: Int, pace: Long = 16): Result<AiClient.Reply> {
        var r: Result<AiClient.Reply>? = null
        thread(isDaemon = true) { r = runCatching { AiClient.once("http://127.0.0.1:${door.localPort}/v1", mapOf("key" to "a-key"), JSONObject().put("x", "y".repeat(kb * 1024)), "Gemini") } }
        val end = System.nanoTime() + 20_000_000_000
        while (r == null) { check(System.nanoTime() < end) { "no end of it" }; phone.rest(pace); Thread.sleep(10) }
        return r!!
    }

    // The body goes out while it is written. With Java's own HTTP code a 401 would then be an exception without a word of the service.
    @Test fun everyAnswerArrives() {
        val said = """{"error":{"message":"because"}}"""
        val all = listOf(Answer(200, """{"a":1}"""), Answer(401, said, "WWW-Authenticate: Basic realm=\"x\""), Answer(429, said, "Retry-After: 7"), Answer(413, said), Answer(503, said), Answer(200, """{"a":2}"""))
        for ((i, a) in all.withIndex()) {
            answers += a
            val kb = listOf(1, 300, 9, 40, 0, 2000)[i]
            val r = ask(kb).getOrThrow()
            assertEquals(a.code, r.code)
            assertEquals(a.json, r.body.toString())
            if (a.code == 429) assertEquals("7", r.line.getHeaderField("retry-after"))
            assertEquals("whole", kb * 1024 + """{"x":""}""".length, got.last())
        }
        assertEquals("each new line would cost most of a second", 1, guests.size)
    }

    // After an approval nobody answered for a while, say.
    @Test fun aLineThatWasClosedMeanwhileIsReplaced() {
        answers += listOf(Answer(200), Answer(200))
        assertEquals(200, ask(5).getOrThrow().code)
        guests.single().close()
        Thread.sleep(100) // until that has come through
        assertEquals(200, ask(300).getOrThrow().code)
        assertEquals(2, guests.size)
    }

    // Android has no limit for this. It would stand there until TCP gives up.
    @Test fun anUploadThatIsStuckEnds() {
        val from = SystemClock.elapsedRealtime()
        val e = ask(12_000, pace = 1000).exceptionOrNull() // more than fits between here and there, and nobody reads it
        assertTrue("$e", e is AiClient.NoLine && e !is AiClient.TooSlow)
        assertFalse("nor is it billed", (e as AiClient.NoLine).sent)
        val took = SystemClock.elapsedRealtime() - from
        assertTrue("$took ms", took in 60_000..200_000)
    }
}
