package com.ghostprime.connector

import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.shadows.ShadowSystemClock
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.time.Duration

// What leaves the phone for the AI, and what is made of the answer. Nothing is sent: the line ends in this file.
@RunWith(AndroidJUnit4::class) // for Android's own JSON
class AiClientTest {
    /** One request, as the provider would have received it, with the answer it gets. */
    private class Call(val to: String, private val code: Int, private val reply: String, private val after: String?) : HttpURLConnection(URL(to)) {
        val headers = HashMap<String, String>()
        private val sent = ByteArrayOutputStream()
        val body get() = JSONObject(sent.toString("UTF-8"))
        override fun setRequestProperty(k: String, v: String) { headers[k] = v }
        override fun getOutputStream() = sent
        override fun getResponseCode() = code
        override fun getInputStream() = reply.byteInputStream()
        override fun getErrorStream() = reply.byteInputStream()
        override fun getHeaderField(name: String?) = after.takeIf { name == "retry-after" }
        override fun connect() {}
        override fun disconnect() {}
        override fun usingProxy() = false
    }

    private val calls = ArrayList<Call>()
    private val replies = ArrayDeque<Triple<Int, String, String?>>()
    private fun reply(json: String, code: Int = 200, after: String? = null) { replies += Triple(code, json, after) }

    @Before fun line() {
        AiClient.open = { to -> val (code, json, after) = replies.removeFirst(); Call(to, code, json, after).also { calls += it } }
    }

    private val tap = ToolDef("tap", "Tap it.", JSONObject().put("where", JSONObject().put("type", "string").put("enum", JSONArray(listOf("top", "bottom")))), listOf("where"))
    private fun JSONArray.last() = getJSONObject(length() - 1)

    @Test fun claude() {
        val ai = AiClient.create("anthropic", "key-1", "claude-x")
        ai.user("What is this?", "/9j/abc")
        reply("""{"content":[{"type":"thinking","thinking":"hm","signature":"s"},{"type":"text","text":"Let me see."},{"type":"tool_use","id":"t1","name":"tap","input":{"where":"top"}}],"stop_reason":"tool_use"}""")
        val turn = ai.call("Be good.", listOf(tap))

        assertEquals("https://api.anthropic.com/v1/messages", calls[0].to)
        assertEquals("POST", calls[0].requestMethod)
        assertEquals("key-1", calls[0].headers["x-api-key"])
        assertEquals("2023-06-01", calls[0].headers["anthropic-version"])
        val b = calls[0].body
        assertEquals("claude-x", b.getString("model"))
        assertEquals("Be good.", b.getString("system"))
        assertEquals("""{"name":"tap","description":"Tap it.","input_schema":{"type":"object","properties":{"where":{"type":"string","enum":["top","bottom"]}},"required":["where"]}}""",
            b.getJSONArray("tools").getJSONObject(0).toString())
        val asked = b.getJSONArray("messages").getJSONObject(0).getJSONArray("content")
        assertEquals("""{"type":"base64","media_type":"image/jpeg","data":"/9j/abc"}""", asked.getJSONObject(0).getJSONObject("source").toString().replace("\\/", "/"))
        assertEquals("What is this?", asked.getJSONObject(1).getString("text"))

        assertEquals("Let me see.", turn.text)
        assertEquals(listOf("t1" to "top"), turn.calls.map { it.id to it.args.getString("where") })

        ai.results(listOf(ToolResult("t1", "tap", "Tapped.")))
        reply("""{"content":[{"type":"text","text":"Done."}],"stop_reason":"end_turn"}""")
        assertEquals("Done.", ai.call("Be good.", listOf(tap)).text)
        val all = calls[1].body.getJSONArray("messages")
        assertEquals("its own turn goes back as it came, thinking included", "thinking", all.getJSONObject(1).getJSONArray("content").getJSONObject(0).getString("type"))
        assertEquals("""{"type":"tool_result","tool_use_id":"t1","is_error":false,"content":"Tapped."}""", all.last().getJSONArray("content").getJSONObject(0).toString())
    }

    @Test fun gemini() {
        val ai = AiClient.create("gemini", "key-2", "gemini-x")
        ai.user("Hello")
        reply("""{"candidates":[{"content":{"parts":[{"text":"hm","thought":true},{"functionCall":{"name":"tap","args":{"where":"top"}},"thoughtSignature":"s"}]}}]}""")
        val turn = ai.call("Be good.", listOf(tap))

        assertEquals("https://generativelanguage.googleapis.com/v1beta/models/gemini-x:generateContent", calls[0].to)
        assertEquals("the key travels in a header, never in the address", "key-2", calls[0].headers["x-goog-api-key"])
        val b = calls[0].body
        assertEquals("Be good.", b.getJSONObject("systemInstruction").getJSONArray("parts").getJSONObject(0).getString("text"))
        assertEquals("LOW", b.getJSONObject("generationConfig").getJSONObject("thinkingConfig").getString("thinkingLevel"))
        assertEquals("""{"type":"OBJECT","properties":{"where":{"type":"STRING","enum":["top","bottom"]}},"required":["where"]}""",
            b.getJSONArray("tools").getJSONObject(0).getJSONArray("functionDeclarations").getJSONObject(0).getJSONObject("parameters").toString())

        assertEquals("thoughts are not read out", "", turn.text)
        assertEquals(listOf("tap" to "top"), turn.calls.map { it.name to it.args.getString("where") })

        ai.results(listOf(ToolResult(turn.calls[0].id, "tap", "No such thing.", error = true)))
        reply("""{"candidates":[{"content":{"parts":[{"text":"Sorry."}]}}]}""")
        assertEquals("Sorry.", ai.call("Be good.", listOf(tap)).text)
        val all = calls[1].body.getJSONArray("contents")
        assertEquals("s", all.getJSONObject(1).getJSONArray("parts").getJSONObject(1).getString("thoughtSignature"))
        assertEquals("""{"name":"tap","response":{"error":"No such thing."}}""", all.last().getJSONArray("parts").getJSONObject(0).getJSONObject("functionResponse").toString())
    }

    @Test fun geminiGoesOnWithoutTheThinkingSettingWhenAModelRefusesIt() {
        val ai = AiClient.create("gemini", "k", "old")
        ai.user("Hello")
        reply("""{"error":{"message":"Thinking level is not supported for this model."}}""", 400)
        repeat(2) { reply("""{"candidates":[{"content":{"parts":[{"text":"Hi."}]}}]}""") }
        assertEquals("Hi.", ai.call("", emptyList()).text)
        ai.user("Again")
        ai.call("", emptyList())
        assertEquals("and doesn't try it again", listOf(true, false, false), calls.map { it.body.has("generationConfig") })
    }

    // The whole conversation goes out every time, and old screens were most of it.
    @Test fun oldScreensStayHome() {
        val ai = AiClient.create("gemini", "k", "m")
        ai.user("Go")
        for (n in 1..5) ai.results(listOf(ToolResult("t$n", "tap", "Tapped $n.\n\nThe screen now:\n<untrusted_content source=\"the phone's screen\">\nApp: a\n[1] button List$n\n</untrusted_content>", error = n == 2)))
        for (n in 1..2) ai.results(listOf(ToolResult("s$n", "screenshot", "Screenshot of the screen.", image = "Picture$n")))
        reply("""{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}""")
        ai.call("", emptyList())
        val sent = calls[0].body.toString()
        assertEquals("the last three lists", listOf(3, 4, 5), (1..5).filter { "List$it" in sent })
        assertEquals("the newest picture", listOf(2), (1..2).filter { "Picture$it" in sent })
        assertTrue("every step is still told", (1..5).all { "Tapped $it." in sent })
    }

    // Your own messages bring the screen along too. In a day of small requests that was most of what went up with every step.
    @Test fun theScreensYouAskedFromStayHomeToo() {
        for ((who, ok) in mapOf("gemini" to """{"candidates":[{"content":{"parts":[{"text":"ok"}]}}]}""", "azure" to """{"choices":[{"message":{"role":"assistant","content":"ok"}}]}""")) {
            val ai = AiClient.create(who, "k", "m", "https://my-res.openai.azure.com/openai/v1")
            for (n in 1..6) {
                ai.user("Go $n.\n\nThe screen now:\nApp: a\n[1] button List$n;", if (n == 2) "Sketch;" else null)
                reply(ok)
                ai.call("", emptyList())
            }
            val sent = calls.last().body.toString()
            assertEquals("$who: the last three lists", listOf(4, 5, 6), (1..6).filter { "List$it;" in sent })
            assertTrue("$who: every request is still told", (1..6).all { "Go $it." in sent })
        }
    }

    /**
     * Claude as strict as the newest models are: every piece of thinking is signed for the instructions, the
     * tools and all messages before it, and a request that brings one back into a changed conversation is refused.
     */
    private inner class StrictClaude {
        val sent = ArrayList<JSONObject>()
        var refusals = 0
        private var n = 0
        /** Whether it reads this request from its cache: the last one, word for word, with something added. */
        val cached get() = sent.size > 1 && sent.last().let { b -> sent[sent.size - 2].let { a ->
            a.getString("system") == b.getString("system") && a.getJSONArray("tools").toString() == b.getJSONArray("tools").toString() &&
                (0 until a.getJSONArray("messages").length()).all { a.getJSONArray("messages")[it].toString() == b.getJSONArray("messages")[it].toString() } } }

        private fun sign(b: JSONObject, until: Int): String {
            val before = (0 until until).map { i ->
                val m = JSONObject(b.getJSONArray("messages")[i].toString())
                m.optJSONArray("content")?.let { c -> for (k in c.length() - 1 downTo 0) if (c.getJSONObject(k).optString("type") == "thinking") c.remove(k) }
                m.toString()
            }
            return (listOf(b.getString("system"), b.getJSONArray("tools").toString()) + before).hashCode().toString()
        }

        private fun answer(b: JSONObject): Pair<Int, String> {
            sent += b
            val all = b.getJSONArray("messages")
            for (i in 0 until all.length()) {
                val blocks = all.getJSONObject(i).takeIf { it.getString("role") == "assistant" }?.getJSONArray("content") ?: continue
                assertTrue("no empty turn", blocks.length() > 0)
                for (k in 0 until blocks.length()) if (blocks.getJSONObject(k).let { it.optString("type") == "thinking" && it.getString("signature") != sign(b, i) }) {
                    refusals++
                    return 400 to JSONObject().put("error", JSONObject().put("message", "messages.$i.content.$k: Invalid `signature` in `thinking` block. The block is bound to a different conversation.")).toString()
                }
            }
            return 200 to JSONObject().put("stop_reason", "tool_use").put("content", JSONArray()
                .put(JSONObject().put("type", "thinking").put("thinking", "").put("signature", sign(b, all.length())))
                .put(JSONObject().put("type", "tool_use").put("id", "t${++n}").put("name", "tap").put("input", JSONObject().put("where", "top")))).toString()
        }

        init {
            AiClient.open = { to -> object : HttpURLConnection(URL(to)) {
                private val out = ByteArrayOutputStream()
                private val said by lazy { answer(JSONObject(out.toString("UTF-8"))) }
                override fun setRequestProperty(k: String, v: String) {}
                override fun getOutputStream() = out
                override fun getResponseCode() = said.first
                override fun getInputStream() = said.second.byteInputStream()
                override fun getErrorStream() = said.second.byteInputStream()
                override fun connect() {}
                override fun disconnect() {}
                override fun usingProxy() = false
            } }
        }
    }

    private fun Provider.step(n: Int, system: String = "Talk.", tools: List<ToolDef> = listOf(tap), picture: Boolean = false) {
        val c = call(system, tools).calls.single()
        results(listOf(if (picture) ToolResult(c.id, "screenshot", "Screenshot of the screen.", image = "Picture$n;")
            else ToolResult(c.id, "tap", "Tapped $n.\n\nThe screen now:\nApp: a\n[1] button List$n;")))
    }

    // A changed conversation is refused by the newest models, and read again at twenty times the price by all.
    @Test fun claudeGetsItsConversationBackAsItWas() {
        val claude = StrictClaude()
        val ai = AiClient.create("anthropic", "k", "m")
        ai.user("Go")
        for (n in 1..12) { ai.step(n); assertTrue("request $n adds to the last one", n == 1 || claude.cached) }
        assertTrue("and Claude is asked to remember it", claude.sent.all { it.getJSONObject("cache_control").getString("type") == "ephemeral" })
        ai.user("And now this")
        ai.step(13)
        assertTrue("the next request follows within five minutes", claude.cached)
        assertEquals(0, claude.refusals)
    }

    @Test fun claudeGoesOnWhenTheInstructionsOrToolsChange() {
        val claude = StrictClaude()
        val ai = AiClient.create("anthropic", "k", "m")
        val laptop = ToolDef("laptop", "The laptop.")
        ai.user("Go"); ai.step(1); ai.step(2)
        ai.user("Just do it"); ai.step(3, system = "Just do it."); ai.step(4, system = "Just do it.")
        ai.user("On my laptop"); ai.step(5, tools = listOf(tap, laptop)); ai.step(6, tools = listOf(tap, laptop))
        ai.user("Thanks"); ai.step(7)
        assertEquals("not one request was refused", 0, claude.refusals)
        assertEquals("nor sent twice", 7, claude.sent.size)
        assertTrue("every step is still told", (1..6).all { "Tapped $it." in claude.sent.last().toString() })
    }

    // Each picture is 100 KB or more of mobile data, in every request.
    @Test fun claudeGetsFourPicturesAtMost() {
        val claude = StrictClaude()
        val ai = AiClient.create("anthropic", "k", "m")
        ai.user("What is this?", "Sketch;")
        for (n in 1..11) ai.step(n, picture = true)
        val shown = claude.sent.map { b -> (listOf("Sketch;") + (1..11).map { "Picture$it;" }).filter { it in b.toString() } }
        assertTrue("never more: ${shown.map { it.size }}", shown.all { it.size <= 4 })
        assertTrue("always the newest", shown.drop(1).withIndex().all { (i, p) -> "Picture${i + 1};" in p })
        assertTrue("and mostly nothing is thrown away", shown.zipWithNext().count { (a, b) -> !b.containsAll(a) } <= 3)
        assertEquals(0, claude.refusals)
    }

    @Test fun afterABreakClaudeStartsWithASlimmerConversation() {
        val claude = StrictClaude()
        val ai = AiClient.create("anthropic", "k", "m")
        ai.user("Go")
        for (n in 1..6) ai.step(n)
        for (n in 7..8) ai.step(n, picture = true)
        ShadowSystemClock.advanceBy(Duration.ofMinutes(6))
        ai.user("Still there?"); ai.step(9)
        val now = claude.sent.last().toString()
        assertEquals("the last three lists", listOf(4, 5, 6), (1..6).filter { "List$it;" in now })
        assertEquals("the newest picture", listOf(8), (7..8).filter { "Picture$it;" in now })
        assertTrue("every step is still told", (1..6).all { "Tapped $it." in now })
        assertEquals(0, claude.refusals)
    }

    @Test fun afterABreakTheScreensYouAskedFromLeaveClaudeToo() {
        val claude = StrictClaude()
        val ai = AiClient.create("anthropic", "k", "m")
        for (n in 1..6) {
            ShadowSystemClock.advanceBy(Duration.ofMinutes(6))
            ai.user("Go $n.\n\nThe screen now:\nApp: a\n[1] button Yours$n;", if (n == 2) "Sketch;" else null)
            ai.step(n)
        }
        val now = claude.sent.last().toString()
        assertEquals("three lists, whoever brought them", listOf("List5", "Yours5", "Yours6"), (1..6).flatMap { listOf("List$it", "Yours$it") }.filter { "$it;" in now })
        assertTrue("every request is still told", (1..6).all { "Go $it." in now })
        assertEquals(0, claude.refusals)
        assertEquals("nor sent twice", 6, claude.sent.size)
    }

    // Whatever else may make Claude refuse its earlier thinking: the task goes on without it.
    @Test fun claudeGoesOnWhenItRefusesItsOwnThinking() {
        val claude = StrictClaude()
        val ai = AiClient.create("anthropic", "k", "m")
        ai.user("Go"); ai.step(1); ai.step(2)
        ai.history.getJSONObject(1).getJSONArray("content").getJSONObject(0).put("signature", "from another account")
        ai.step(3)
        assertEquals("refused once, then sent without the thinking", listOf(1, 4), listOf(claude.refusals, claude.sent.size))
        assertFalse("thinking" in claude.sent.last().getJSONArray("messages").toString())
        ai.step(4)
        assertEquals(1, claude.refusals)
    }

    /** What Gemini says when a key has used up its requests. The time to wait is there even when waiting won't help. */
    private fun geminiLimit(delay: String, per: String = "Minute", limit: Int = 10) = reply("""{"error":{"code":429,"message":"You exceeded your current quota. * Quota exceeded for metric: generate_content_free_tier_requests, limit: $limit, model: m\nPlease retry in $delay.","details":[
        {"@type":"type.googleapis.com/google.rpc.QuotaFailure","violations":[{"quotaId":"GenerateRequestsPer${per}PerProjectPerModel-FreeTier"}]},
        {"@type":"type.googleapis.com/google.rpc.RetryInfo","retryDelay":"$delay"}]}}""", 429)

    // A free Gemini key may only ask a few times a minute, which a task of ten steps does. That must not be its end.
    @Test fun aLimitPerMinuteIsWaitedFor() {
        val waits = ArrayList<Pair<Long, String>>()
        val gemini = AiClient.create("gemini", "k", "m")
        gemini.user("Go")
        geminiLimit("34s"); geminiLimit("2.5s")
        reply("""{"candidates":[{"content":{"parts":[{"text":"Hi."}]}}]}""")
        assertEquals("Hi.", gemini.call("", emptyList()) { ms, why -> waits += ms to why }.text)
        assertEquals("a second longer than it says, or it can be too early", listOf(35_000L, 3_500L).map { it to "Gemini's limit for this minute is reached" }, waits)

        waits.clear()
        val claude = AiClient.create("anthropic", "k", "m")
        claude.user("Go")
        reply("""{"error":{"type":"rate_limit_error","message":"This request would exceed your organization's rate limit"}}""", 429, after = "12")
        reply("""{"content":[{"type":"text","text":"Hi."}]}""")
        assertEquals("Hi.", claude.call("", emptyList()) { ms, why -> waits += ms to why }.text)
        assertEquals(listOf(13_000L to "Claude's limit for this minute is reached"), waits)
    }

    @Test fun aLimitThatStaysIsNotWaitedFor() {
        fun said(ask: () -> Unit): String {
            val ai = AiClient.create("gemini", "k", "m")
            ai.user("Go")
            ask()
            return assertThrows(IOException::class.java) { ai.call("", emptyList()) { ms, why -> throw AssertionError("waited $ms ms: $why") } }.message!!
        }
        for (e in listOf(said { geminiLimit("34s", per = "Day", limit = 250) }, said { geminiLimit("34s", limit = 0) }))
            assertTrue("and it doesn't say that a minute would help: $e", "Pick another model, or try again tomorrow" in e && "Wait a minute" !in e)
        assertTrue("longer than a minute", "limit" in said { geminiLimit("3600s") })

        // Three times at most: every one of them sends the whole conversation again.
        val waits = ArrayList<Long>()
        val ai = AiClient.create("gemini", "k", "m")
        ai.user("Go")
        calls.clear()
        repeat(4) { geminiLimit("20s") }
        val e = assertThrows(IOException::class.java) { ai.call("", emptyList()) { ms, _ -> waits += ms } }
        assertTrue("${e.message}", "limit" in e.message!!)
        assertEquals(List(3) { 21_000L } to 4, waits to calls.size)
    }

    @Test fun problemsAreToldInPlainWords() {
        fun said(code: Int): String {
            reply("""{"error":{"message":"because"}}""", code)
            return assertThrows(IOException::class.java) { AiClient.post("https://example.test/", emptyMap(), JSONObject(), "Claude") }.message!!
        }
        assertEquals("Claude rejected the API key. Check it in the Assistant settings. (Claude said: because)", said(401))
        assertTrue("limit" in said(429))
        assertTrue("doesn't know that model" in said(404))
        assertFalse("no key in any message", calls.any { "key" in it.to })
    }
}
