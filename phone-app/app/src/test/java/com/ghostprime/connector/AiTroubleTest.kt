package com.ghostprime.connector

import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.SocketException
import java.net.URL
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList

// What can go wrong with the AI itself, seen from the chat and with each of the three: this minute's limit is reached, nothing comes
// back, a request is refused. (Without internet: InternetTest.) The line ends in this file.
@RunWith(ParameterizedRobolectricTestRunner::class)
class AiTroubleTest(private val who: String) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun ais() = listOf(arrayOf("gemini"), arrayOf("anthropic"), arrayOf("azure"))
    }

    @get:Rule val phone = Phone()

    /** What the AI answers to one request, in its own dialect. [after]: the header that says how long to wait. */
    private class Answer(val code: Int, json: String, val after: String? = null) { val body = JSONObject(json) }

    private val answers = ConcurrentLinkedQueue<Answer>()
    private val sent = CopyOnWriteArrayList<JSONObject>()
    private var begun = 0 // conversations

    private val name = mapOf("gemini" to "Gemini", "anthropic" to "Claude", "azure" to "Azure").getValue(who)

    private fun says(text: String) = Answer(200, when (who) {
        "gemini" -> """{"candidates":[{"finishReason":"STOP","content":{"role":"model","parts":[{"text":"$text"}]}}]}"""
        "anthropic" -> """{"stop_reason":"end_turn","content":[{"type":"text","text":"$text"}]}"""
        else -> """{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"$text"}}]}"""
    })

    /** It wants the volume up: a step that needs no screen. */
    private fun louder(id: String = "t1") = Answer(200, when (who) {
        "gemini" -> """{"candidates":[{"finishReason":"STOP","content":{"role":"model","parts":[{"functionCall":{"name":"device","args":{"action":"volume_up"}}}]}}]}"""
        "anthropic" -> """{"stop_reason":"tool_use","content":[{"type":"tool_use","id":"$id","name":"device","input":{"action":"volume_up"}}]}"""
        else -> """{"choices":[{"finish_reason":"tool_calls","message":{"role":"assistant","content":null,"tool_calls":[{"id":"$id","type":"function","function":{"name":"device","arguments":"{\"action\":\"volume_up\"}"}}]}}]}"""
    })

    private fun limit(seconds: Int) = if (who == "gemini") Answer(429, """{"error":{"message":"Quota exceeded, limit: 10","details":[{"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"${seconds}s"}]}}""")
        else Answer(429, """{"error":{"message":"Too many requests"}}""", after = "$seconds")

    /** Neither words nor a tool. [thought]: it thought about it, and that is all. */
    private fun nothing(thought: Boolean = false) = Answer(200, when (who) {
        "gemini" -> if (thought) """{"candidates":[{"finishReason":"STOP","content":{"role":"model","parts":[{"text":"hm","thought":true}]}}]}""" else """{"candidates":[{"finishReason":"MALFORMED_FUNCTION_CALL"}]}"""
        "anthropic" -> """{"stop_reason":"end_turn","content":[${if (thought) """{"type":"thinking","thinking":"","signature":"s"}""" else ""}]}"""
        else -> """{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":null}}]}"""
    })

    private fun problem(code: Int) = Answer(code, """{"error":{"message":"because"}}""")
    /** The way to the AI is gone, and nothing else. */
    private fun gone() = Answer(-1, "{}")

    private val turns get() = { b: JSONObject -> (b.optJSONArray("contents") ?: b.getJSONArray("messages")).let { a -> (0 until a.length()).map(a::getJSONObject) } }
    /** The conversation as it went out last, and the last thing said in it. */
    private fun talk() = turns(sent.last()).joinToString("\n").replace("\n", " ").replace("\\\"", "\"")
    private fun end() = turns(sent.last()).last().toString()

    /** What makes a service refuse a conversation: an empty turn, a tool call without its result right after it, and at Gemini two turns of the user in a row. */
    private fun wrong(b: JSONObject): String? {
        val all = turns(b)
        fun parts(m: JSONObject): List<JSONObject> = (m.optJSONArray("parts") ?: m.optJSONArray("content"))?.let { a -> (0 until a.length()).map(a::getJSONObject) }.orEmpty()
        for ((i, m) in all.withIndex()) {
            val role = m.getString("role")
            val next = all.getOrNull(i + 1)
            val own = role == "model" || role == "assistant"
            if (own && next == null) return "turn $i: the AI had the last word"
            if (parts(m).isEmpty() && m.optString("content").isEmpty()) return "turn $i is empty"
            if (who == "gemini" && role == next?.getString("role")) return "turns $i and ${i + 1} are both the $role's"
            if (own && parts(m).lastOrNull()?.optString("type") == "thinking") return "turn $i ends with thinking"
            val open = when (who) {
                "gemini" -> parts(m).count { it.has("functionCall") } - (if (own) parts(next!!).count { it.has("functionResponse") } else 0)
                "anthropic" -> parts(m).filter { it.optString("type") == "tool_use" }.map { it.getString("id") }.let { ids -> if (ids.isEmpty()) 0 else (ids - parts(next!!).map { it.optString("tool_use_id") }.toSet()).size }
                else -> (m.optJSONArray("tool_calls")?.length() ?: 0).let { n -> n - all.drop(i + 1).takeWhile { it.getString("role") == "tool" }.size.coerceAtMost(n) }
            }
            if (open != 0) return "turn $i: $open tool calls without a result"
        }
        return null
    }
    private val broken = CopyOnWriteArrayList<String>()

    private inner class Line(to: String) : HttpURLConnection(URL(to)) {
        private val body = ByteArrayOutputStream()
        private val answer by lazy {
            val b = JSONObject(body.toString("UTF-8"))
            sent += b
            wrong(b)?.let { broken += "request ${sent.size}: $it" }
            answers.poll() ?: error("Nobody told the AI what to say to request ${sent.size}")
        }
        override fun setRequestProperty(k: String, v: String) {}
        override fun getOutputStream() = body
        override fun getResponseCode() = if (requestMethod == "HEAD") 204 else if (answer.code < 0) throw SocketException("Connection reset") else answer.code // HEAD: a look whether there is internet
        override fun getInputStream() = answer.body.toString().byteInputStream()
        override fun getErrorStream() = answer.body.toString().byteInputStream()
        override fun getHeaderField(name: String?) = answer.after.takeIf { name == "retry-after" }
        override fun connect() {}
        override fun disconnect() {}
        override fun usingProxy() = false
    }

    private val said = CopyOnWriteArrayList<String>()
    private val notes = CopyOnWriteArrayList<String>()
    private val steps = LinkedHashMap<Int, String>()
    private val face = object : Engine.Face {
        override fun answer(text: String, stopped: Boolean, failed: Boolean) { said += (if (failed) "FAILED: " else if (stopped) "STOPPED: " else "") + text }
        override fun note(text: String) { notes += text }
        override fun step(id: Int, label: String) { steps[id] = "… $label" }
        override fun stepDone(id: Int, ok: Boolean, err: String?) { steps[id] = (if (ok) "✓ " else "✗ ") + steps[id]!!.drop(2) }
    }

    private fun ai() = AiClient.create(who, "a-key", "m", "https://my-res.openai.azure.com/openai/v1").also { begun++ }

    @Before fun line() {
        AiClient.open = { Line(it) }
        phone.ai(FakeAi())
        Engine.makeProvider = { _, _, _, _ -> ai() }
        phone.accessibility()
        phone.otherApp("Maps", "com.maps", "Zoom in")
        Engine.attach(face)
    }

    @After fun leave() {
        Engine.detach(face)
        assertEquals("every conversation was one its service takes", emptyList<String>(), broken)
    }

    /** Asks for [text] and waits for what comes back. */
    private fun ask(text: String, vararg answers: Answer): String {
        said.clear(); steps.clear()
        this.answers += answers
        Engine.submit(text)
        phone.until("the end of \"$text\"") { said.isNotEmpty() && !Engine.running }
        return said.single()
    }

    // ---------- A limit per minute ----------

    // Ten steps are ten requests, and a free key has hardly more than that in a minute.
    @Test fun aLimitPerMinuteIsNotTheEnd() {
        assertEquals("All done.", ask("Make it louder and tell me", louder(), limit(4), says("All done.")))
        val wait = "✓ $name's limit for this minute is reached. Going on in ${if (who == "azure") 4 else 5} s"
        assertEquals("the wait is a step like any other", listOf("✓ Volume up", wait), steps.values.toList())
        assertEquals("and nothing is asked twice in it", 3, sent.size)
    }

    @Test fun stopEndsThatWaitAtOnce() {
        answers += limit(50)
        Engine.submit("Make it louder and tell me")
        phone.until("the wait") { steps.isNotEmpty() }
        phone.rest(5000)
        assertTrue("$said", said.isEmpty())
        Engine.stopAll()
        phone.rest(1000)
        phone.until("the end") { said.isNotEmpty() }
        assertEquals(listOf("STOPPED: Stopped."), said)
        assertTrue("$steps", steps.values.single().startsWith("✗ $name's limit"))
        phone.rest(60_000)
        assertEquals("nothing goes out later", 1, sent.size)
    }

    // There the steps can't be seen, and whoever asked is standing there.
    @Test fun aLockedPhoneSaysHowLongInsteadOfWaiting() {
        answers += limit(30)
        val ui = object : PhoneAgent.Ui {
            override fun step(label: String): (Boolean, String?) -> Unit = { _, _ -> }
            override fun approve(action: String, details: String) = false
            override fun ask(question: String) = ""
        }
        val e = runCatching { PhoneAgent(phone.app, ai(), ui, locked = true).run("What is the capital of Rwanda?") }.exceptionOrNull()
        assertEquals("$name's limit for this minute is reached. Try again in ${if (who == "azure") 30 else 31} seconds.", e?.message)
    }

    // ---------- No answer ----------

    // A broken tool call at Gemini, an empty turn at Claude: once more is mostly enough.
    @Test fun anEmptyAnswerIsAskedForOnceMore() {
        for (thought in listOf(false, true)) {
            assertEquals("All done.", ask("Make it louder and tell me", louder(), nothing(thought), says("All done.")))
            assertTrue("it hears why it is asked again: ${end()}", "not from the user: your last answer arrived empty" in end())
            assertEquals("what was done isn't done again", listOf("✓ Volume up"), steps.values.toList())
        }
        assertEquals(6, sent.size)
    }

    @Test fun noAnswerIsNotDone() {
        answers += listOf(louder(), nothing(), nothing())
        Engine.submit("Make it louder and tell me")
        Engine.submit("And then this")
        phone.until("the end") { said.isNotEmpty() && !Engine.running }
        phone.rest()
        assertTrue("$said", said.single().startsWith("FAILED: $name gave no answer"))
        assertEquals("asked twice and not more, and the next task doesn't start on a screen that is half done", 3, sent.size)
        assertTrue(Engine.queue.isEmpty())
    }

    @Test fun whatTheAiRefusesIsNotAskedTwice() {
        val e = ask("Make it louder and tell me", louder(), when (who) {
            "gemini" -> Answer(200, """{"promptFeedback":{"blockReason":"PROHIBITED_CONTENT"}}""")
            "anthropic" -> Answer(200, """{"stop_reason":"refusal","content":[]}""")
            else -> Answer(200, """{"choices":[{"finish_reason":"content_filter","message":{"role":"assistant","content":""}}]}""")
        })
        assertTrue(e, Regex("FAILED: (Gemini won't answer this|Claude declined this request|Azure's content filter stopped the answer).*").matches(e))
        assertEquals(2, sent.size)
    }

    @Test fun fortyStepsAreNotDoneEither() {
        val e = ask("Make it louder and tell me", *Array(PhoneAgent.MAX_STEPS) { louder("t$it") })
        assertTrue(e, e.startsWith("FAILED: I stopped after 40 steps."))
        assertEquals("All done.", ask("Go on", says("All done.")))
        assertEquals("and it can go on from there", 1, begun)
    }

    // ---------- What it still knows after a failure ----------

    @Test fun tryAgainMeansSomethingAfterAFailure() {
        for (trouble in listOf(arrayOf(problem(403)), arrayOf(gone(), gone()))) {
            val before = sent.size
            assertTrue("$said", ask("Make it louder and tell me", louder(), *trouble).startsWith("FAILED: "))
            assertEquals("All done.", ask("Try again", says("All done.")))
            assertEquals(before + trouble.size + 2, sent.size)
            assertTrue("it knows what: ${talk()}", "Make it louder" in talk() && "\"volume_up" in talk())
        }
        assertEquals("one conversation", 1, begun)
        assertEquals("nothing to explain", emptyList<String>(), notes)
    }

    // The next message can be about something else, and a message to Anna mustn't go out along with it.
    @Test fun itKnowsThatTheFailedTaskIsOver() {
        ask("Write to Anna that I'm late", problem(403))
        ask("How warm is it?", says("Warm."))
        assertTrue(talk(), Regex("Write to Anna.*this broke off here, unfinished.*How warm").containsMatchIn(talk()))
    }

    // Stop would mean "with my next message" otherwise.
    @Test fun itKnowsThatAStoppedTaskIsOver() {
        answers += listOf(louder(), limit(50))
        Engine.submit("Write to Anna that I'm late")
        phone.until("the wait") { steps.size == 2 }
        Engine.stopAll()
        phone.until("the end") { said.isNotEmpty() && !Engine.running }
        ask("How warm is it?", says("Warm."))
        assertTrue(talk(), Regex("Write to Anna.*this broke off here, unfinished.*How warm").containsMatchIn(talk()))
        assertEquals(1, begun)
    }

    @Test fun aConversationThatTheAiRefusesIsLeftBehind() {
        ask("Make it louder and tell me", problem(400))
        assertTrue("the chat says so: $notes", "new conversation" in notes.single())
        assertEquals("Hi.", ask("Hello", says("Hi.")))
        assertEquals(2, begun)
        assertFalse(talk(), "Make it louder" in talk())
    }

    // It may have grown too long for what the key may send in a minute, and then every message would fail from here on.
    @Test fun afterTwoMessagesWithoutAnyAnswerItStartsAnew() {
        ask("One", says("Hi."))
        ask("Two", problem(403))
        ask("Three", says("Hi."))
        ask("Four", problem(403))
        repeat(2) { ask("Five", gone(), gone()) } // the line says nothing about the conversation
        assertEquals(1, begun)
        assertEquals(emptyList<String>(), notes)
        ask("Six", problem(403))
        ask("Seven", problem(403))
        assertTrue("$notes", "new conversation" in notes.single())
        ask("Eight", says("Hi."))
        assertEquals(2, begun)
        assertFalse(talk(), "One" in talk())
    }
}
