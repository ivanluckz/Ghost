package com.ghostprime.connector

import android.graphics.Rect
import android.view.View
import android.widget.CheckBox
import android.widget.EditText
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.RobolectricTestRunner
import java.io.ByteArrayOutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.UnknownHostException

private const val V1 = "https://my-res.openai.azure.com/openai/v1"

/**
 * A stand-in for an Azure resource with the key "good-key", strict in the same places as shared/test/fake-azure.mjs: each
 * deployment name behaves like one family of models. Passing here is no proof that a real resource agrees.
 * [behind]: which of them answers under another name.
 */
class FakeAzure(private val behind: Map<String, String> = emptyMap(), private val script: (turn: Int, last: String) -> Any = { turn, _ -> if (turn == 0) listOf("screenshot") else "Done." }) {
    class Seen(val path: String, val key: String?, val auth: String?, val body: JSONObject, val follows: Boolean)
    val seen = ArrayList<Seen>()
    var bare = false // like a gateway that leaves out what was used
    private val thoughts = HashSet<String>()
    private var busy = 0

    private val none = setOf("luna", "chatonly") // take tools on Chat Completions only without thinking
    private val only = setOf("astra", "forgetful", "stuck") // take tools on the Responses API only (codex: anything at all)
    private val chatOnly = setOf("chatonly", "stuck", "old") // have no Responses API

    fun install() { AiClient.open = { Line(it) } }

    private inner class Line(to: String) : HttpURLConnection(URL(to)) {
        private val headers = HashMap<String, String>()
        private val sent = ByteArrayOutputStream()
        private var back = HashMap<String, String>()
        private val reply by lazy {
            check(url.host == "my-res.openai.azure.com") { "A test must not use the internet: $url" }
            val b = JSONObject(sent.toString("UTF-8"))
            seen += Seen(url.path.removePrefix("/openai/v1"), headers["api-key"], headers["authorization"], b, instanceFollowRedirects)
            answer(url.path.removePrefix("/openai/v1"), headers["api-key"], b, back)
        }
        override fun setRequestProperty(k: String, v: String) { headers[k.lowercase()] = v }
        override fun getOutputStream() = sent
        override fun getResponseCode() = reply.first
        override fun getHeaderField(name: String) = reply.let { back[name.lowercase()] }
        override fun getInputStream() = reply.second.byteInputStream()
        override fun getErrorStream() = reply.second.byteInputStream()
        override fun connect() {}
        override fun disconnect() {}
        override fun usingProxy() = false
    }

    private fun bad(message: String, code: String? = null, inner: String = "") = 400 to """{"error":{"message":${JSONObject.quote(message)},"code":${code?.let(JSONObject::quote)}$inner}}"""

    private fun answer(path: String, key: String?, b: JSONObject, back: HashMap<String, String>): Pair<Int, String> {
        val m = b.getString("model").let { behind[it] ?: it }
        if (m == "moved") return 307 to ""
        if (key != "good-key") return 401 to """{"error":{"code":"401","message":"Access denied due to invalid subscription key or wrong API endpoint."}}"""
        when (m) {
            "plain", "luna", "chatonly", "astra", "codex", "forgetful", "stuck", "old", "notools", "blind" -> {}
            "strict" -> return bad("The response was filtered due to the prompt triggering Azure OpenAI's content management policy.", "content_filter",
                ""","innererror":{"code":"ResponsibleAIPolicyViolation","content_filter_result":{"hate":{"filtered":false},"self_harm":{"filtered":true}}}""")
            "embed" -> return bad("The chatCompletion operation does not work with the specified model, embed. Please choose different model and try again.", "OperationNotSupported")
            "long" -> return bad("This model's maximum context length is 128000 tokens. However, your messages resulted in 200000 tokens.", "context_length_exceeded")
            "busy" -> if (busy++ % 3 < 2) { back["retry-after-ms"] = "20"; back["retry-after"] = "1"; return 429 to """{"error":{"code":"429","message":"Requests have exceeded the token rate limit of your current pricing tier."}}""" }
            "full" -> { back["retry-after"] = "3600"; return 429 to """{"error":{"code":"429","message":"Requests have exceeded the token rate limit."}}""" }
            "noquota" -> return 429 to """{"error":{"code":"insufficient_quota","message":"Insufficient quota available for instant inference."}}"""
            "web" -> return 200 to "<html>A page, not an API</html>"
            else -> return 404 to """{"error":{"code":"DeploymentNotFound","message":"The API deployment for this resource does not exist."}}"""
        }
        return if (path == "/chat/completions") chat(m, b) else if (path == "/responses" && m !in chatOnly) responses(m, b) else 404 to """{"error":{"code":"404","message":"Resource not found"}}"""
    }

    private fun JSONArray.each() = (0 until length()).map { getJSONObject(it) }
    private fun hasPicture(b: JSONObject) = "\"data:image" in b.toString()

    private fun chat(m: String, b: JSONObject): Pair<Int, String> {
        val tools = b.optJSONArray("tools")
        val effort = b.optString("reasoning_effort")
        if (m == "codex") return bad("The requested operation is unsupported.", "OperationNotSupported")
        if (tools != null && tools.length() == 0) return bad("[] is too short - 'tools'")
        for (f in b.keys()) if (f !in setOf("model", "messages", "tools", "reasoning_effort")) return bad("Unknown parameter: '$f'.")
        if (m == "old" && effort.isNotEmpty()) return bad("Unrecognized request argument supplied: reasoning_effort")
        if (tools != null && m == "notools") return bad("'tools' is not supported with this model.", "unsupported_parameter")
        val rule = "Function tools with reasoning_effort are not supported for $m in /v1/chat/completions. To use function tools, use /v1/responses or set reasoning_effort to 'none'."
        if (tools != null && m in none && effort != "none") return bad(rule)
        if (tools != null && m in only) return bad(if (effort == "none") "Unsupported value: 'reasoning_effort' does not support 'none' with this model." else rule)
        if (m == "blind" && hasPicture(b)) return bad("Invalid content type. image_url is only supported by certain models.")
        val open = HashSet<String>()
        var turn = 0
        var last = ""
        for (x in b.getJSONArray("messages").each()) {
            if (x.getString("role") == "tool") { if (!open.remove(x.getString("tool_call_id"))) return bad("messages with role 'tool' must be a response to a preceeding message with 'tool_calls'."); last = x.getString("content"); continue }
            if (open.isNotEmpty()) return bad("An assistant message with 'tool_calls' must be followed by tool messages responding to each 'tool_call_id'.")
            x.optJSONArray("tool_calls")?.let { turn++; for (c in it.each()) open += c.getString("id") }
            if (x.getString("role") != "assistant" && x.isNull("content")) return bad("Invalid value for 'content': expected a string, got null.")
        }
        val say = script(turn, last)
        val message = JSONObject().put("role", "assistant").put("refusal", JSONObject.NULL).put("annotations", JSONArray())
        if (say is List<*>) message.put("content", JSONObject.NULL).put("tool_calls", JSONArray(say.mapIndexed { i, n -> JSONObject().put("id", "call_${turn}_$i").put("type", "function").put("function", JSONObject().put("name", n).put("arguments", "{\"n\":$turn}")) }))
        else message.put("content", say)
        return 200 to JSONObject().apply { if (!bare) put("usage", JSONObject().put("prompt_tokens", 11).put("completion_tokens", 7).put("total_tokens", 18)) }.put("choices", JSONArray().put(JSONObject().put("index", 0).put("finish_reason", if (say is List<*>) "tool_calls" else "stop").put("message", message))).toString()
    }

    private fun responses(m: String, b: JSONObject): Pair<Int, String> {
        for (f in b.keys()) if (f !in setOf("model", "input", "instructions", "tools", "store", "include", "reasoning")) return bad("Unknown parameter: '$f'.")
        if (b.optBoolean("store", true)) return bad("The test wants store: false")
        if ("odd request" in b.toString()) return bad("Invalid 'input[0].content': this text can't be read.") // Chat Completions takes it
        if (m == "forgetful" && b.has("include")) return bad("Encrypted content is not supported with this model.")
        for (t in b.getJSONArray("tools").each()) if (t.optString("type") != "function" || !t.has("name") || !t.has("parameters")) return bad("Missing required parameter: 'tools[0].name'.")
        val open = HashSet<String>()
        var turn = 0
        var last = ""
        var thinking: String? = null
        for (x in b.getJSONArray("input").each()) when (x.getString("type")) {
            "reasoning" -> { thinking = x.getString("encrypted_content"); if (thinking !in thoughts) return bad("The encrypted content could not be verified.") }
            "function_call" -> { if (m != "forgetful" && x.has("id") && thinking == null) return bad("Item 'function_call' was provided without its required 'reasoning' item."); open += x.getString("call_id"); thinking = null; turn++ }
            "function_call_output" -> { if (!open.remove(x.getString("call_id"))) return bad("No tool call found for function call output with call_id ${x.getString("call_id")}."); last = x.getString("output") }
            "message" -> x.optJSONArray("content")?.each()?.forEach { if (it.getString("type") !in setOf("input_text", "input_image", "output_text")) return bad("Invalid value: '${it.getString("type")}'.") }
            else -> return bad("Invalid value: '${x.getString("type")}'.")
        }
        if (open.isNotEmpty()) return bad("No tool output found for function call ${open.first()}.")
        val say = script(turn, last)
        val out = JSONArray()
        val sealed = "sealed-$turn-${seen.size}"
        out.put(JSONObject().put("type", "reasoning").put("id", "rs_$turn").put("summary", JSONArray()).put("encrypted_content", if (b.has("include")) sealed.also { thoughts += it } else JSONObject.NULL))
        if (say is List<*>) say.forEachIndexed { i, n -> out.put(JSONObject().put("type", "function_call").put("id", "fc_$i").put("call_id", "call_${turn}_$i").put("name", n).put("arguments", "{\"n\":$turn}").put("status", "completed")) }
        else out.put(JSONObject().put("type", "message").put("role", "assistant").put("status", "completed").put("content", JSONArray().put(JSONObject().put("type", "output_text").put("text", say).put("annotations", JSONArray()))))
        return 200 to JSONObject().apply { if (!bare) put("usage", JSONObject().put("input_tokens", 11).put("output_tokens", 7).put("total_tokens", 18)) }.put("status", "completed").put("error", JSONObject.NULL).put("incomplete_details", JSONObject.NULL).put("output", out).toString()
    }
}

// What leaves the phone for an Azure resource, and what is made of its answers and refusals. Nothing is sent.
@RunWith(RobolectricTestRunner::class) // for Android's own JSON
class AzureTest {
    private val az = FakeAzure()
    private val tools = listOf(ToolDef("screenshot", "Look at the screen", JSONObject().put("n", JSONObject().put("type", "number"))))

    @Before fun line() { Azure.forget(); az.install() }

    private fun ai(model: String, key: String = "good-key") = AiClient.create("azure", key, model, V1)
    private fun fails(model: String, key: String = "good-key"): AzureError = assertThrows(AzureError::class.java) { ai(model, key).let { it.user("Hi"); it.call("Be good.", tools) { _, _ -> } } }

    @Test fun addresses() {
        fun at(typed: String) = AzureAddress.parse(typed).let { listOf(it.base, it.known, it.deployment) }
        for (typed in listOf("my-res", "MY-RES", "my-res.openai.azure.com", " https://My-Res.openai.azure.com/ ", "https://my-res.openai.azure.com/openai/v1/", "https://my-res.cognitiveservices.azure.com/",
            "https://my-res.openai.azure.com/openai/v1/chat/completions", "https://my-res.openai.azure.com/openai/v1/responses"))
            assertEquals(typed, listOf(V1, true, ""), at(typed))
        assertEquals("a target address from the portal names the deployment too", listOf(V1, true, "gpt 5"), at("https://my-res.openai.azure.com/openai/deployments/gpt%205/chat/completions?api-version=2025-01-01-preview"))
        assertEquals(listOf("https://my-res.services.ai.azure.com/openai/v1", true, ""), at("https://my-res.services.ai.azure.com/api/projects/demo"))
        assertEquals("a company's gateway keeps its path", listOf("https://gw.azure-api.net/ai/openai/v1", false, ""), at("https://gw.azure-api.net/ai/openai/v1/chat/completions"))
        for (fake in listOf("https://my-res.openai.azure.com.evil.example/", "https://evil.example/my-res.openai.azure.com", "https://my-res.openai.azure.com:8443", "https://openai.azure.com", "https://a.b.openai.azure.com"))
            assertFalse(fake, AzureAddress.parse(fake).known)
        for (bad in listOf("", "http://my-res.openai.azure.com", "https://u:p@my-res.openai.azure.com", "https://", "two words", "ftp://my-res.openai.azure.com", "my_res"))
            assertTrue(bad, assertThrows(IllegalArgumentException::class.java) { AzureAddress.parse(bad) }.message!!.length > 20)
        for (key in listOf("0123456789abcdef0123456789ABCDEF", "a1B2".repeat(21)))
            assertTrue("a key in the wrong field is not looked up as a server", "looks like a key" in assertThrows(IllegalArgumentException::class.java) { AzureAddress.parse(key) }.message!!)
    }

    /** A question, a tool call with a picture, an answer: on every family of models, with as few requests as it takes. */
    @Test fun everyFamilyOfModels() {
        for ((model, first, path) in listOf(
            Triple("plain", 1, "/chat/completions"), Triple("old", 2, "/chat/completions"), Triple("chatonly", 3, "/chat/completions"),
            Triple("luna", 2, "/responses"), Triple("astra", 2, "/responses"), Triple("codex", 2, "/responses"), Triple("forgetful", 3, "/responses"))) {
            az.seen.clear()
            val ai = ai(model)
            ai.user("What's on the screen?")
            val turn = ai.call("Be good.", tools)
            assertEquals("$model: a null isn't read out as a word", "", turn.text)
            assertEquals(model, listOf("screenshot", "call_0_0", 0), turn.calls.single().let { listOf(it.name, it.id, it.args.getInt("n")) })
            assertEquals("$model: requests until it knew how", first, az.seen.size)
            ai.results(listOf(ToolResult("call_0_0", "screenshot", "Screenshot of the screen.", image = "/9j/AAAA")))
            assertEquals(model, "Done.", ai.call("Be good.", tools).text)
            assertEquals("$model: and it remembers", first + 1, az.seen.size)
            val last = az.seen.last()
            assertEquals(model, listOf(path, "good-key", null, false), listOf(last.path, last.key, last.auth, last.follows))
            assertTrue("$model: the picture goes along", "data:image/jpeg;base64,/9j/AAAA" in last.body.toString().replace("\\/", "/"))
            assertTrue("$model: and the instructions", "Be good." in last.body.toString())
            // A new chat starts with what was learned.
            ai(model).let { it.user("Again"); it.call("Be good.", tools) }
            assertEquals("$model: one request", first + 2, az.seen.size)
        }
    }

    @Test fun itsThinkingGoesBackUntouched() {
        val long = FakeAzure { turn, last -> if (turn < 3) listOf("screenshot") else "Done after $last" }
        long.install()
        val ai = ai("astra")
        ai.user("Go")
        for (n in 0..2) ai.results(ai.call("", tools).calls.map { ToolResult(it.id, it.name, "result $n") })
        assertEquals("Done after result 2", ai.call("", tools).text)
        val kinds = long.seen.last().body.getJSONArray("input").let { a -> (0 until a.length()).map { a.getJSONObject(it).getString("type") } }
        assertEquals(listOf("message") + List(3) { listOf("reasoning", "function_call", "function_call_output") }.flatten(), kinds)
    }

    /** Sends one message and gives the addresses it went to. */
    private fun way(model: String, text: String = "Hi"): List<String> {
        val before = az.seen.size
        ai(model).let { it.user(text); it.call("", tools) }
        return az.seen.drop(before).map { it.path }
    }

    // A refusal can be about one request: the next one has to work as if nothing had happened.
    @Test fun oneRefusedRequestDoesNotSpoilTheDeployment() {
        for (first in listOf(false, true)) {
            Azure.forget()
            if (!first) way("astra")
            val e = assertThrows(AzureError::class.java) { way("astra", "An odd request") }
            assertTrue("what is wrong, and nothing about tools: ${e.message}", "can't be read" in e.message!!)
            assertEquals(listOf("/responses"), way("astra"))
        }
        way("luna")
        assertEquals("what one way in refuses, the other may take", listOf("/responses", "/chat/completions"), way("luna", "An odd request"))
        assertEquals("but only this once: here it can think while it uses tools", listOf("/responses"), way("luna"))
    }

    @Test fun anotherModelBehindTheSameNameIsFoundOut() {
        fun put(model: String) = FakeAzure(mapOf("mine" to model)).install()
        fun works() = ai("mine").let { it.user("Hi"); it.call("", tools).calls.size }
        put("luna"); assertEquals(1, works())
        put("chatonly"); assertEquals("the Responses API is gone: the other way in is found", 1, works())
        Azure.forget()
        put("chatonly"); assertEquals(1, works())
        put("astra"); assertNull("Save starts from nothing", Azure.check("good-key", "mine", V1)); assertEquals(1, works())
        put("stuck"); assertTrue("can't use Ghost-Prime's tools" in fails("mine").message!!)
        put("old"); assertEquals("a verdict isn't kept either", 1, works())
    }

    @Test fun thinkingItCannotReadAnyMoreIsLeftOut() {
        val go = { turn: Int, _: String -> if (turn < 3) listOf("screenshot") else "Done." }
        FakeAzure(script = go).install()
        val ai = ai("astra")
        fun step() = ai.call("", tools).also { t -> ai.results(t.calls.map { ToolResult(it.id, it.name, "ok") }) }
        ai.user("Go"); step(); step()
        val later = FakeAzure(script = go) // the same address, but it knows nothing of what was thought before
        later.install()
        step()
        assertEquals("refused once, then sent without", 2, later.seen.size)
        assertEquals("Done.", step().text)
        assertTrue("and what it thinks from now on goes back", later.seen.last().body.let { it.has("include") && "sealed" in it.toString() })
    }

    @Test fun aKeyThatCannotBeOneIsNeitherSentNorShown() {
        for (who in listOf("azure", "anthropic", "gemini")) for (key in listOf("••••••", "secret\u200Bkey", "two words")) {
            val e = assertThrows(java.io.IOException::class.java) { AiClient.create(who, key, "plain", V1).let { it.user("Hi"); it.call("", tools) { _, _ -> } } }
            assertEquals(who, AiClient.NOT_A_KEY, e.message)
        }
        assertEquals(0, az.seen.size)
    }

    @Test fun aModelThatCannotSeeGoesOnWithWords() {
        val ai = ai("blind")
        ai.user("Go")
        ai.results(ai.call("", tools).calls.map { ToolResult(it.id, it.name, "Screenshot of the screen.", image = "/9j/AAAA") })
        assertEquals("Done.", ai.call("", tools).text)
        assertTrue("You can't see pictures" in az.seen.last().body.toString())
    }

    @Test fun oldScreensStayHome() {
        val ai = ai("plain")
        ai.user("Go")
        for (n in 1..5) { ai.history.put(JSONObject("""{"role":"assistant","content":null,"tool_calls":[{"id":"t$n","type":"function","function":{"name":"tap","arguments":"{}"}}]}""")); ai.results(listOf(ToolResult("t$n", "tap", "Tapped $n.\n\nThe screen now:\nApp: a\n[1] button List$n", image = "Picture$n"))) }
        ai.call("", tools)
        val sent = az.seen.last().body.toString()
        assertEquals("the last three lists", listOf(3, 4, 5), (1..5).filter { "List$it" in sent })
        assertEquals("the newest picture", listOf(5), (1..5).filter { "Picture$it" in sent })
        assertTrue("every step is still told", (1..5).all { "Tapped $it." in sent })
    }

    @Test fun refusalsAreToldInPlainWords() {
        assertEquals("Azure's content filter blocked this (self harm). It can be wrong: try other words or a new chat. How strict it is, is set on the deployment in Azure.", fails("strict").message)
        for ((model, kind, part) in listOf(Triple("missing", "deployment", "no deployment called \"missing\""), Triple("embed", "model", "can't chat"), Triple("long", "long", "too long"),
            Triple("notools", "model", "can't use Ghost-Prime's tools"), Triple("stuck", "model", "can't use Ghost-Prime's tools"), Triple("moved", "address", "on to another site"),
            Triple("noquota", "quota", "waiting won't help"), Triple("full", "busy", "limit for this minute"), Triple("web", "address", "not Azure's chat API")))
            fails(model).let { assertEquals(model, kind, it.kind); assertTrue("$model: ${it.message}", part in it.message!!) }
        assertEquals("Azure didn't accept the key. The key and the address must belong to the same resource.", fails("plain", "other-key").message)
        AiClient.open = { throw UnknownHostException("my-res.openai.azure.com") }
        assertEquals("Couldn't reach my-res.openai.azure.com. Check the address in the Assistant settings, and that you're online.", assertThrows(AiClient.NoLine::class.java) { ai("plain").let { it.user("Hi"); it.call("", tools) } }.message)
    }

    @Test fun aBusyResourceIsWaitedFor() {
        val waits = ArrayList<Pair<Long, String>>()
        val ai = ai("busy")
        ai.user("Hi")
        ai.call("", tools) { ms, why -> waits += ms to why }
        assertEquals("as long as Azure says", List(2) { 20L to "Azure's limit for this minute is reached" }, waits)
        assertEquals("Azure is busy right now. It couldn't be tested just now.", Azure.check("good-key", "busy", V1))
        assertThrows("Stop ends the wait", Halted::class.java) { ai("busy").let { it.user("Hi"); it.call("", tools) { _, _ -> throw Halted() } } }
    }

    @Test fun aKeyNeverGoesToTheWrongCompany() {
        assertThrows(IllegalArgumentException::class.java) { AiClient.create("nope", "k", "m") }
        assertNull(Azure.check("good-key", "luna", V1))
    }
}

/** The form in Settings: checked here, tested with Azure, and only then saved. */
@RunWith(ParameterizedRobolectricTestRunner::class)
class AzureFormTest(private val look: String) {
    companion object {
        @JvmStatic @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun looks() = listOf(arrayOf("night"), arrayOf("day"))
    }

    @get:Rule val phone = Phone(night = look == "night")
    private val az = FakeAzure()
    private val window get() = phone.activity.window.decorView
    private fun field(hint: String) = window.all().filterIsInstance<EditText>().first { it.isShown && it.hint.contains(hint) }
    private fun shown(part: String) = window.words().any { part in it }
    /** In the part of the screen that shows it, not somewhere up or down the form. */
    private fun inSight(part: String): Boolean {
        phone.rest()
        // A smooth scroll moves when the window is drawn, and here that only happens for a picture.
        window.all().filterIsInstance<ScrollView>().forEach { it.computeScroll() }
        phone.rest()
        val v = window.all().filterIsInstance<TextView>().first { it.isShown && part in it.text }
        val r = Rect()
        return v.getGlobalVisibleRect(r) && r.height() == v.height
    }
    private fun save() { window.all().first { it.isShown && (it as? TextView)?.text?.toString() == "Save" }.performClick(); phone.rest() }

    private fun form() {
        Azure.forget()
        az.install()
        phone.open()
        phone.tap(R.id.headSettings)
        window.list("AI").setSelection(AiClient.PROVIDERS.keys.indexOf("azure"))
        phone.rest()
    }

    @Test fun setUp() {
        form()
        assertTrue("it says that it costs", shown("Azure bills your own account"))
        save()
        assertTrue(shown("Enter your Azure resource's address"))
        assertTrue("right under the field it is about", inSight("Enter your Azure resource's address") && field("my-resource").isFocused)
        field("my-resource").setText("my-res")
        save()
        assertTrue(shown("Paste the key too"))
        field("API key").setText("good\u200Bkey") // an invisible space, as web pages have them
        save()
        assertTrue("under the key", shown(AiClient.NOT_A_KEY) && inSight(AiClient.NOT_A_KEY) && field("API key").isFocused)
        field("API key").setText("good-key")
        save()
        assertTrue(shown("Enter the deployment's name"))
        assertTrue("nothing was sent so far", az.seen.isEmpty())
        field("gpt-6-luna").setText("missing")
        save()
        phone.until("Azure's refusal") { shown("no deployment called \"missing\"") }
        assertTrue("it can be seen", inSight("no deployment called \"missing\""))
        phone.picture("settings-azure-$look")
        assertEquals("nothing is saved", "gemini", Prefs.provider(phone.app))
        assertEquals("cut off", emptyList<String>(), window.cut())

        field("gpt-6-luna").setText("luna")
        save()
        phone.until("the answer") { shown("Saved and tested.") }
        assertEquals(listOf("azure", "good-key", "luna", V1), listOf(Prefs.provider(phone.app), Prefs.aiKey(phone.app, "azure"), Prefs.aiModel(phone.app, "azure"), Prefs.aiBase(phone.app, "azure")))
        assertFalse("the key is not shown", window.all().filterIsInstance<TextView>().any { it !is EditText && "good-key" in it.text })
    }

    @Test fun anAddressThatIsNotMicrosofts() {
        form()
        field("my-resource").setText("https://ai.example.org/openai/v1")
        field("API key").setText("good-key")
        field("gpt-6-luna").setText("plain")
        save()
        assertTrue(shown("ai.example.org isn't one of Microsoft's addresses"))
        assertTrue("the key stays here", az.seen.isEmpty())
        assertTrue("with the box to tick", inSight("isn't one of Microsoft's addresses") && inSight("Use this address anyway"))
        phone.picture("settings-azure-unknown-$look")
        val asked = ArrayList<String>()
        AiClient.open = { asked += it; throw UnknownHostException() }
        window.all().filterIsInstance<CheckBox>().first { it.isShown && it.text == "Use this address anyway" }.isChecked = true
        save()
        phone.until("the try") { shown("Couldn't reach ai.example.org") }
        assertEquals(listOf("https://ai.example.org/openai/v1/chat/completions"), asked)
        field("my-resource").setText("https://other.example.org/openai/v1")
        save()
        assertTrue("another one is asked about again", shown("other.example.org isn't one of Microsoft's addresses"))
        assertEquals(1, asked.size)
    }

    @Test fun theStopForTheMonth() {
        Prefs.saveAi(phone.app, "azure", "good-key", "luna", V1)
        AzureMeter.count(phone.app, 1_234_567)
        form()
        val stop = window.all().filterIsInstance<Spinner>().first { it.isShown && it.selectedItem == "Never" }
        assertEquals("a screen reader can say what it is for", stop, window.all().filterIsInstance<TextView>().first { it.labelFor == stop.id }.let { window.list(it.text.toString()) })
        assertTrue(window.words().toString(), shown("1,234,567 tokens used on this phone this month"))
        assertNull("no limit, no stop", AzureMeter.stop(phone.app))
        stop.setSelection(1)
        phone.rest()
        assertEquals("1,000,000 tokens", stop.selectedItem)
        assertEquals(1_000_000L, AzureMeter.limit(phone.app))
        assertTrue("${AzureMeter.stop(phone.app)}", Regex("Azure stops at 1,000,000 tokens a month, as you set it, and [A-Z][a-z]+ is there\\. .*").matches(AzureMeter.stop(phone.app)!!))
        stop.requestRectangleOnScreen(Rect(0, 0, stop.width, stop.height + 300))
        phone.rest()
        phone.picture("settings-azure-stop-$look")
        assertEquals("cut off", emptyList<String>(), window.cut())
        window.list("AI").setSelection(0)
        phone.rest()
        assertFalse("only Azure has one", stop.isShown)
        phone.app.getSharedPreferences("azure_meter", 0).edit().putString("month", "2026-01").commit()
        assertEquals("a new month starts at nothing", 0L, AzureMeter.used(phone.app))
        assertNull(AzureMeter.stop(phone.app))
    }

    /** Every request counts, and at the stop none goes out: also in the middle of a task. */
    @Test fun aTaskEndsAtTheStop() {
        val az = FakeAzure { turn, _ -> if (turn == 0) listOf("read_screen") else "It is late." }.apply { install() }
        Azure.forget()
        Prefs.saveAi(phone.app, "azure", "good-key", "plain", V1)
        Engine.makeProvider = AiClient::create
        phone.open()
        phone.accessibility()
        fun ask(words: String) { Engine.submit(words); phone.until("the end") { !Engine.running } }
        ask("How late is it on this phone, please?")
        assertEquals(2 to 36L, az.seen.size to AzureMeter.used(phone.app))
        AzureMeter.saveLimit(phone.app, 40)
        Engine.newChat()
        ask("And now, please?")
        assertTrue(window.words().toString(), shown("Azure stops at 40 tokens a month, as you set it"))
        assertEquals("one more, then the number was reached", 3 to 54L, az.seen.size to AzureMeter.used(phone.app))
        ask("Please?")
        assertEquals("and none after that", 3, az.seen.size)

        AzureMeter.saveLimit(phone.app, 0)
        Engine.newChat()
        az.bare = true
        ask("And without numbers, please?")
        assertEquals(5, az.seen.size)
        assertTrue("about four characters a token: ${AzureMeter.used(phone.app)}", AzureMeter.used(phone.app) in 1500L..20_000L)
    }

    @Test fun anEmptyKeyForgetsIt() {
        Prefs.saveAi(phone.app, "azure", "good-key", "luna", V1)
        form()
        assertEquals("one saved before there was a list stands in it", "luna", window.list("Deployment").selectedItem)
        field("API key").setText("")
        save()
        assertEquals("" to "", Prefs.aiKey(phone.app, "azure") to Prefs.aiBase(phone.app, "azure"))
        assertTrue(shown("the key is gone from this phone"))
    }

    /** The whole way: a task on the Assistant tab, Azure on the other end, and Stop during a wait. */
    @Test fun aTask() {
        FakeAzure { turn, _ -> if (turn == 0) listOf("read_screen") else "It is late." }.install()
        Azure.forget()
        Prefs.saveAi(phone.app, "azure", "good-key", "luna", V1)
        Engine.makeProvider = AiClient::create
        phone.open()
        phone.accessibility()
        Engine.submit("How late is it on this phone, please?")
        phone.until("the answer") { !Engine.running }
        assertTrue(window.words().toString(), shown("It is late."))

        AiClient.open = { FakeAzureBusy(it) }
        Engine.submit("And in Kigali, right now?")
        phone.until("the wait") { shown("Azure's limit for this minute is reached. Going on in 50 s") }
        Engine.stopAll()
        phone.until("the end") { !Engine.running }
        assertTrue(shown("Stopped."))
    }

    private class FakeAzureBusy(to: String) : HttpURLConnection(URL(to)) {
        private val sent = ByteArrayOutputStream()
        override fun setRequestProperty(k: String, v: String) {}
        override fun getOutputStream() = sent
        override fun getResponseCode() = 429
        override fun getHeaderField(name: String) = if (name.equals("retry-after", true)) "50" else null
        override fun getErrorStream() = """{"error":{"code":"429","message":"Too many tokens."}}""".byteInputStream()
        override fun connect() {}
        override fun disconnect() {}
        override fun usingProxy() = false
    }
}
