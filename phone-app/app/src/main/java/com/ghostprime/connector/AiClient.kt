package com.ghostprime.connector

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.io.OutputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import kotlin.concurrent.thread

// The phone's own AI, for the Assistant tab: Gemini, Claude or the user's own Azure resource (Azure.kt),
// called directly with the user's API key (no laptop). Same shapes as the browser extension's agent.js. Each provider keeps its
// conversation in its own native format, and model turns go back unchanged (Gemini's thought
// signatures and Claude's thinking blocks must be returned as they came).
data class ToolCall(val id: String, val name: String, val args: JSONObject)
data class Turn(val text: String, val calls: List<ToolCall>)
data class ToolResult(val id: String, val name: String, val text: String, val image: String? = null, val error: Boolean = false)
data class ToolDef(val name: String, val description: String, val params: JSONObject = JSONObject(), val required: List<String> = emptyList())

interface Provider {
    val history: JSONArray
    /** [image]: base64 JPEG or PNG. */
    fun user(text: String, image: String? = null)
    /** [wait]: what to do while a busy AI needs time (how long, and why); it throws [Halted] when the task is stopped meanwhile. */
    fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit = { ms, _ -> Thread.sleep(ms) }): Turn
    fun results(results: List<ToolResult>)
    /** Something the app has to say in the middle of a task, after what the tools answered. */
    fun note(text: String) = user(text)
}

class Halted : IOException("Stopped.")

object AiClient {
    val PROVIDERS = linkedMapOf(
        "gemini" to "Gemini (Google)",
        "anthropic" to "Claude (Anthropic)",
        "azure" to "Azure (Microsoft)"
    )
    val MODELS = mapOf(
        "gemini" to listOf("gemini-3.8-flash", "gemini-flash-latest", "gemini-pro-latest"),
        "anthropic" to listOf("claude-opus-5-6", "claude-sonnet-5-6", "claude-haiku-5-5", "claude-fable-5-2")
    )
    val KEY_HINT = mapOf(
        "gemini" to "Free key from aistudio.google.com/apikey",
        "anthropic" to "API key from console.anthropic.com (billed to the key)",
        "azure" to "Key 1 or Key 2 of that resource, from the Azure portal. Azure bills your own account for what you use. Saving sends one tiny test message (a fraction of a cent)."
    )

    /** [base]: only Azure's address is the user's own. */
    fun create(provider: String, key: String, model: String, base: String = ""): Provider = when (provider) {
        "gemini" -> Gemini(key, model)
        "anthropic" -> Anthropic(key, model)
        "azure" -> Azure(key, model, base)
        else -> throw IllegalArgumentException("Pick an AI in the Assistant settings first.") // and never hand its key to another company
    }

    // Busy / overloaded answers are retried with growing waits, and a limit per minute as soon as the answer allows it. Key errors
    // are not, and neither is a limit that a minute doesn't lift.
    private val RETRY_WAITS = longArrayOf(2000, 5000, 10000)
    private val BUSY = setOf(500, 502, 503, 504, 529)

    /** The line to the provider. The tests put their own here, so they send nothing. */
    internal var open: (String) -> HttpURLConnection = { URL(it).openConnection() as HttpURLConnection }

    private val ui = Handler(Looper.getMainLooper())
    private val lines = ConcurrentHashMap<Thread, HttpURLConnection>() // what each thread is waiting for

    /** Does [work], which waits for [c], so that [hangUp] can end it. */
    internal fun <T> on(c: HttpURLConnection, work: () -> T): T {
        lines[Thread.currentThread()] = c
        try { return work() } finally { lines.remove(Thread.currentThread()) }
    }

    /** Ends what [who] is waiting for, and for one second also what it starts to wait for: Stop can come just before a
     *  request. Not done by the caller itself, which may be the screen's thread: Android allows no network work there. */
    internal fun hangUp(who: Thread) {
        if (who.isAlive) thread(name = "hang up") {
            var n = 0
            while (who.isAlive && n++ < 20) { lines[who]?.let { runCatching { it.disconnect() } }; Thread.sleep(50) }
        }
    }

    class Reply(val code: Int, val body: JSONObject, val line: HttpURLConnection)

    // Copied from a field that shows dots, or with an invisible space from a web page. Android refuses to send
    // it, and its own message about that would show the whole key in the chat.
    const val NOT_A_KEY = "That can't be the key: it has characters in it that no key has. Copy it again."
    fun canBeKey(k: String) = k.all { it in '!'..'~' }

    /** One request and its whole answer, good or bad; [NoLine] when there is none. [follow]: off for an address the user typed, or Java sends the key along to wherever it redirects. */
    internal fun once(url: String, headers: Map<String, String>, body: JSONObject, who: String, follow: Boolean = true): Reply {
        if (!headers.values.all(::canBeKey)) throw IOException(NOT_A_KEY)
        var sent = false
        fun lost(e: IOException) = NoLine(url, "I couldn't reach $who. Try again in a moment.", e, sent)
        val c = try { open(url) } catch (e: IOException) { throw lost(e) }
        var through = false
        try { return on(c) {
            c.requestMethod = "POST"
            c.instanceFollowRedirects = follow
            c.connectTimeout = 15000
            c.readTimeout = 90000
            c.doOutput = true
            c.setRequestProperty("content-type", "application/json")
            for ((k, v) in headers) c.setRequestProperty(k, v)
            val all = body.toString().toByteArray()
            c.setFixedLengthStreamingMode(all.size) // sent as it is written. Android would keep it otherwise, and send it while we wait for the answer.
            c.outputStream.use { through = true; send(all, it, c) } // this is what connects
            sent = true
            val code = c.responseCode
            // Read to the end and not disconnected: the next step then reuses this connection, which
            // saves a whole TLS handshake per step (most of a second on a slow line).
            val text = (if (code in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
            val j = runCatching { JSONObject(text) }.getOrNull()
            // Half an answer isn't an empty one: the task would end here and look finished.
            if (j == null && code in 200..299 && (text.isBlank() || text.trimStart().startsWith("{"))) throw IOException("The answer broke off.")
            Reply(code, j ?: JSONObject(), c)
        } } catch (e: IOException) {
            c.disconnect()
            throw if (through && e is java.net.SocketTimeoutException) TooSlow(url, "$who didn't answer within 90 seconds. It may be overloaded: try again, or pick another model.")
            else lost(e)
        }
    }

    private const val PIECE = 8 * 1024
    private const val STUCK = 60_000L

    // Android has no limit for sending (looked up in 11 to 16), and a dead line only shows when TCP gives up, after a quarter of an hour. So we
    // hang up when a piece doesn't get away for a minute. A line that is only slow has time for the whole of it.
    private fun send(all: ByteArray, to: OutputStream, c: HttpURLConnection) {
        val hangUp = Runnable { thread(name = "hang up") { runCatching { c.disconnect() } } } // no network work on the screen's thread
        try {
            for (from in all.indices step PIECE) {
                ui.removeCallbacks(hangUp)
                ui.postDelayed(hangUp, STUCK)
                to.write(all, from, minOf(PIECE, all.size - from))
            }
            to.flush() // or the last piece would go out while nobody watches
        } finally { ui.removeCallbacks(hangUp) }
    }

    fun post(url: String, headers: Map<String, String>, body: JSONObject, who: String, wait: (Long, String) -> Unit = { ms, _ -> Thread.sleep(ms) }): JSONObject {
        var attempt = 0
        while (true) {
            val r = once(url, headers, body, who)
            if (r.code in 200..299) return r.body
            val ms = if (r.code == 429) limitEnds(r) else RETRY_WAITS.getOrNull(attempt).takeIf { r.code in BUSY }
            if (ms != null && attempt++ < RETRY_WAITS.size) {
                wait(ms, if (r.code == 429) "$who's limit for this minute is reached" else "$who is busy")
                continue
            }
            val why = errorText(who, r.code, r.body)
            throw if (r.code == 400 || r.code == 413) BadRequest(why) else IOException(why)
        }
    }

    // A limit for the whole day, or a model that this key has no free use of at all. Gemini names a time to try again even then.
    private val USED_UP = Regex("PerDay|limit: 0\\b")
    private val DELAY = Regex("\"retryDelay\":\"([\\d.]+)s\"")

    /** How long until a limit per minute lets us in again. Null when that is long, when nobody says, and when waiting won't help. */
    private fun limitEnds(r: Reply): Long? {
        val said = r.body.toString()
        if (USED_UP.containsMatchIn(said)) return null
        val s = (DELAY.find(said)?.groupValues?.get(1) ?: r.line.getHeaderField("retry-after"))?.toDoubleOrNull() // Gemini's way, and Claude's
        return s?.takeIf { it in 0.0..60.0 }?.let { ((it + 1) * 1000).toLong() } // a second more: they round down
    }

    /** The AI won't take this conversation as it stands, so asking the same again is no use. */
    class BadRequest(m: String) : IOException(m)
    /** An answer without a word or a tool in it. It isn't put into the conversation, so it can be asked for again. */
    class NoAnswer(who: String, val why: String) : IOException("$who gave no answer${if (why.isEmpty()) "" else " ($why)"}, so this isn't finished. Ask me again, or pick another model.")
    /** Whether [e] would come again with the next message in the same conversation. Anything but an IOException broke off in the middle of a turn. */
    fun spoils(e: Exception) = e is BadRequest || e is AzureError && e.kind in setOf("filter", "long", "other") || e !is IOException
    /** The request got lost on the way to [url], or its answer did ([sent]: then it is billed all the same). PhoneAgent finds out whether that is the internet. */
    open class NoLine(val url: String, m: String, why: Throwable? = null, val sent: Boolean = false) : IOException(m, why)
    class TooSlow(url: String, m: String) : NoLine(url, m, sent = true)

    fun mime(image: String) = if (image.startsWith("/9j/")) "image/jpeg" else "image/png"

    // Every request sends the whole conversation again. Old screens are no use once the screen has
    // changed, and were most of the upload: only the newest picture and the last three lists stay. Your own messages
    // bring the screen along too, so theirs count like those of the tools.
    const val SCREEN = "\n\nThe screen now:\n" // stands before a list, and nothing comes after it

    /** For a walk through a conversation from its end: the first [keep] lists it is shown stay, and the others leave. */
    internal class Lists(private val keep: Int) {
        private var seen = 0
        /** Whether [key] of [o] was shortened. */
        fun slim(o: JSONObject, key: String): Boolean {
            val t = o.optString(key)
            if (SCREEN !in t || ++seen <= keep) return false
            o.put(key, t.substringBefore(SCREEN) + " (older screen left out)")
            return true
        }
    }

    // The provider's own message is kept: a 403 can be a disabled API or region.
    private fun errorText(who: String, code: Int, body: JSONObject): String {
        val msg = body.optJSONObject("error")?.optString("message")
        val detail = if (!msg.isNullOrBlank()) " ($who said: ${msg.take(300)})" else ""
        return when (code) {
            401, 403 -> "$who rejected the API key. Check it in the Assistant settings.$detail"
            429 -> if (USED_UP.containsMatchIn(body.toString())) "$who's limit for this key and model is used up. Pick another model, or try again tomorrow.$detail"
                else "$who says you've hit a rate or quota limit. Wait a minute, or try another model.$detail"
            404 -> "$who doesn't know that model. Pick another one in the Assistant settings.$detail"
            in BUSY -> "$who is busy right now. Try again in a minute, or pick another model."
            else -> "$who error $code${if (!msg.isNullOrBlank()) ": $msg" else ""}"
        }
    }
}

class Anthropic(private val key: String, private val model: String) : Provider {
    override val history = JSONArray()
    private var frame = "" // the instructions and tools the last request went out with
    private var asked = 0L // when that was

    override fun user(text: String, image: String?) {
        val content: Any = if (image == null) text else JSONArray().put(picture(image)).put(words(text))
        history.put(JSONObject().put("role", "user").put("content", content))
        if (SystemClock.elapsedRealtime() - asked > REMEMBERS) slim(1, 3)
    }

    private fun words(text: String) = JSONObject().put("type", "text").put("text", text)
    private fun picture(image: String) = JSONObject().put("type", "image").put("source",
        JSONObject().put("type", "base64").put("media_type", AiClient.mime(image)).put("data", image))

    // Claude checks that a conversation comes back as it was. After a change to the instructions, the tools or
    // an earlier message it refuses its own thinking from before (Opus 5.6 always, others on some accounts), and
    // the request fails. So nothing is edited while a task runs, which also lets Claude read what it already
    // knows from its cache, at a twentieth of the price. Old screens leave when that cache has gone cold anyway,
    // and old pictures when there are more than PICTURES: each is 100 KB or more of mobile data in every request.
    // The thinking leaves with them.
    private fun slim(pictures: Int, lists: Int) {
        var p = 0; var changed = false
        val l = AiClient.Lists(lists)
        for (i in history.length() - 1 downTo 0) {
            val m = history.getJSONObject(i).takeIf { it.optString("role") == "user" } ?: continue
            val blocks = m.optJSONArray("content")
            if (blocks == null) { if (l.slim(m, "content")) changed = true; continue }
            for (k in blocks.length() - 1 downTo 0) {
                val b = blocks.getJSONObject(k)
                when {
                    b.optString("type") == "image" -> if (++p > pictures) { blocks.put(k, words("(older picture left out)")); changed = true }
                    b.optString("type") == "text" -> if (l.slim(b, "text")) changed = true
                    b.optString("type") != "tool_result" -> {}
                    b.opt("content") is JSONArray -> if (++p > pictures) { b.put("content", "(older screenshot left out)"); changed = true }
                    else -> if (l.slim(b, "content")) changed = true
                }
            }
        }
        if (changed) forgetThinking()
    }

    private fun forgetThinking() {
        for (i in 0 until history.length()) {
            val blocks = history.getJSONObject(i).takeIf { it.optString("role") == "assistant" }?.optJSONArray("content") ?: continue
            for (k in blocks.length() - 1 downTo 0) if (blocks.getJSONObject(k).optString("type") in THINKING) blocks.remove(k)
            if (blocks.length() == 0) blocks.put(words("(no answer)"))
        }
    }

    private fun pictures(): Int = (0 until history.length()).sumOf { i ->
        val blocks = history.getJSONObject(i).takeIf { it.optString("role") == "user" }?.optJSONArray("content") ?: return@sumOf 0
        (0 until blocks.length()).count { k -> blocks.getJSONObject(k).let { it.optString("type") == "image" || it.opt("content") is JSONArray } }
    }

    override fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit): Turn {
        if (pictures() > PICTURES) slim(1, Int.MAX_VALUE)
        val toolbox = JSONArray(tools.map {
            JSONObject().put("name", it.name).put("description", it.description)
                .put("input_schema", JSONObject().put("type", "object").put("properties", it.params).put("required", JSONArray(it.required)))
        })
        // Talk or Just do it, a paired laptop, a locked phone: each comes with its own instructions or tools.
        val now = "$system\n$toolbox"
        if (now != frame) { if (frame.isNotEmpty()) forgetThinking(); frame = now }
        val body = JSONObject()
            .put("model", model)
            .put("max_tokens", 16000)
            .put("cache_control", JSONObject().put("type", "ephemeral"))
            .put("system", system)
            .put("tools", toolbox)
            .put("messages", history)
        fun send() = AiClient.post("https://api.anthropic.com/v1/messages",
            mapOf("x-api-key" to key, "anthropic-version" to "2023-06-01"), body, "Claude", wait)
        val j = try { send() } catch (e: IOException) {
            // The one refusal that can be put right from here: go on without the thinking it no longer accepts.
            if (REFUSED.containsMatchIn(e.message ?: "")) { forgetThinking(); send() } else throw e
        }
        asked = SystemClock.elapsedRealtime()
        if (j.optString("stop_reason") == "refusal") throw AiClient.BadRequest("Claude declined this request.")
        val content = j.optJSONArray("content") ?: JSONArray()
        val text = StringBuilder()
        val calls = mutableListOf<ToolCall>()
        for (i in 0 until content.length()) {
            val b = content.getJSONObject(i)
            when (b.optString("type")) {
                "text" -> text.append(b.optString("text")).append('\n')
                "tool_use" -> calls += ToolCall(b.getString("id"), b.getString("name"), b.optJSONObject("input") ?: JSONObject())
            }
        }
        // An empty turn, or one with nothing but thinking in it, would make every later request fail.
        if (text.isBlank() && calls.isEmpty()) throw AiClient.NoAnswer("Claude", j.optString("stop_reason"))
        history.put(JSONObject().put("role", "assistant").put("content", content))
        return Turn(text.toString().trim(), calls)
    }

    private companion object {
        const val REMEMBERS = 5 * 60_000L // Claude's cache lasts five minutes after its last use
        const val PICTURES = 4
        val THINKING = setOf("thinking", "redacted_thinking")
        val REFUSED = Regex("signature.*thinking|thinking.*signature", RegexOption.IGNORE_CASE)
    }

    override fun results(results: List<ToolResult>) {
        val blocks = JSONArray()
        for (r in results) {
            val block = JSONObject().put("type", "tool_result").put("tool_use_id", r.id).put("is_error", r.error)
            if (r.image != null) {
                block.put("content", JSONArray()
                    .put(JSONObject().put("type", "text").put("text", r.text))
                    .put(picture(r.image)))
            } else block.put("content", r.text)
            blocks.put(block)
        }
        history.put(JSONObject().put("role", "user").put("content", blocks))
    }
}

class Gemini(private val key: String, private val model: String) : Provider {
    override val history = JSONArray()

    private var quick = true // off for a model that refuses the setting

    // Into the last turn while that is still the user's (what the tools answered, or a request that got no answer): Gemini wants its own turn right after that one.
    override fun user(text: String, image: String?) {
        val last = history.optJSONObject(history.length() - 1)?.takeIf { it.optString("role") == "user" }
            ?: JSONObject().put("role", "user").put("parts", JSONArray()).also { history.put(it) }
        last.getJSONArray("parts").put(JSONObject().put("text", text)).apply { if (image != null) put(picture(image)) }
    }

    private fun picture(image: String) = JSONObject().put("inlineData", JSONObject().put("mimeType", AiClient.mime(image)).put("data", image))

    private fun slim() {
        var pictures = 0
        val lists = AiClient.Lists(3)
        for (i in history.length() - 1 downTo 0) {
            val parts = history.getJSONObject(i).takeIf { it.optString("role") == "user" }?.optJSONArray("parts") ?: continue
            for (k in parts.length() - 1 downTo 0) {
                val p = parts.getJSONObject(k)
                if (p.has("inlineData")) { if (++pictures > 1) parts.put(k, JSONObject().put("text", "(older screenshot left out)")) }
                lists.slim(p, "text")
                p.optJSONObject("functionResponse")?.optJSONObject("response")?.let { lists.slim(it, if (it.has("error")) "error" else "result") }
            }
        }
    }

    // Gemini's schema types are upper-case enum names.
    private fun schema(s: JSONObject): JSONObject {
        val out = JSONObject().put("type", s.optString("type", "object").uppercase())
        s.optString("description").takeIf { it.isNotEmpty() }?.let { out.put("description", it) }
        s.optJSONArray("enum")?.let { out.put("enum", it) }
        s.optJSONObject("properties")?.let { props ->
            val p = JSONObject()
            for (k in props.keys()) p.put(k, schema(props.getJSONObject(k)))
            out.put("properties", p)
        }
        s.optJSONArray("required")?.takeIf { it.length() > 0 }?.let { out.put("required", it) }
        return out
    }

    override fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit): Turn {
        val decls = JSONArray(tools.map {
            val d = JSONObject().put("name", it.name).put("description", it.description)
            if (it.params.length() > 0) d.put("parameters", schema(JSONObject().put("type", "object").put("properties", it.params).put("required", JSONArray(it.required))))
            d
        })
        val body = JSONObject()
            .put("systemInstruction", JSONObject().put("parts", JSONArray().put(JSONObject().put("text", system))))
            .put("contents", history)
            .put("tools", JSONArray().put(JSONObject().put("functionDeclarations", decls)))
        slim()
        // Tapping through an app needs little thought, and thinking is most of the wait.
        if (quick) body.put("generationConfig", JSONObject().put("thinkingConfig", JSONObject().put("thinkingLevel", "LOW")))
        fun ask() = AiClient.post("https://generativelanguage.googleapis.com/v1beta/models/$model:generateContent",
            mapOf("x-goog-api-key" to key), body, "Gemini", wait)
        val j = try { ask() } catch (e: AiClient.BadRequest) {
            if (!quick || e.message?.contains("think", true) != true) throw e
            quick = false
            body.remove("generationConfig")
            ask()
        }
        j.optJSONObject("promptFeedback")?.optString("blockReason")?.takeIf { it.isNotEmpty() }?.let { throw AiClient.BadRequest("Gemini won't answer this ($it). Try other words.") }
        val cand = j.optJSONArray("candidates")?.optJSONObject(0)
        val parts = cand?.optJSONObject("content")?.optJSONArray("parts") ?: JSONArray()
        val text = StringBuilder()
        val calls = mutableListOf<ToolCall>()
        for (i in 0 until parts.length()) {
            val p = parts.getJSONObject(i)
            if (p.has("text") && !p.optBoolean("thought")) text.append(p.getString("text")).append('\n')
            p.optJSONObject("functionCall")?.let { fc ->
                calls += ToolCall(fc.optString("id", "c$i"), fc.getString("name"), fc.optJSONObject("args") ?: JSONObject())
            }
        }
        // A candidate can come back with no parts (e.g. MALFORMED_FUNCTION_CALL); an empty model turn
        // in the history would make every later request fail.
        if (text.isBlank() && calls.isEmpty()) throw AiClient.NoAnswer("Gemini", cand?.optString("finishReason").orEmpty())
        history.put(JSONObject().put("role", "model").put("parts", parts))
        return Turn(text.toString().trim(), calls)
    }

    override fun results(results: List<ToolResult>) {
        val parts = JSONArray()
        for (r in results) {
            val fr = JSONObject().put("name", r.name)
                .put("response", JSONObject().put(if (r.error) "error" else "result", r.text))
            if (!r.id.matches(Regex("c\\d+"))) fr.put("id", r.id)
            parts.put(JSONObject().put("functionResponse", fr))
        }
        for (r in results) r.image?.let { parts.put(picture(it)) }
        history.put(JSONObject().put("role", "user").put("parts", parts))
    }
}
