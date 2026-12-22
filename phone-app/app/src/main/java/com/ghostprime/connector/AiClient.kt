package com.ghostprime.connector

import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL

// The phone's own AI, for the Assistant tab: Gemini or Claude, called directly with the user's
// API key (no laptop). Same shapes as the browser extension's agent.js. Each provider keeps its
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
    fun call(system: String, tools: List<ToolDef>): Turn
    fun results(results: List<ToolResult>)
}

object AiClient {
    val PROVIDERS = linkedMapOf(
        "gemini" to "Gemini (Google)",
        "anthropic" to "Claude (Anthropic)"
    )
    val MODELS = mapOf(
        "gemini" to listOf("gemini-3.8-flash", "gemini-flash-latest", "gemini-pro-latest"),
        "anthropic" to listOf("claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1")
    )
    val KEY_HINT = mapOf(
        "gemini" to "Free key from aistudio.google.com/apikey",
        "anthropic" to "API key from console.anthropic.com (billed to the key)"
    )

    fun create(provider: String, key: String, model: String): Provider = when (provider) {
        "anthropic" -> Anthropic(key, model)
        else -> Gemini(key, model)
    }

    // Busy / overloaded answers are retried with growing waits; key and quota errors are not.
    private val RETRY_WAITS = longArrayOf(2000, 5000, 10000)
    private val BUSY = setOf(500, 502, 503, 504, 529)

    fun post(url: String, headers: Map<String, String>, body: JSONObject, who: String): JSONObject {
        var attempt = 0
        while (true) {
            val c = URL(url).openConnection() as HttpURLConnection
            try {
                c.requestMethod = "POST"
                c.connectTimeout = 15000
                c.readTimeout = 90000
                c.doOutput = true
                c.setRequestProperty("content-type", "application/json")
                for ((k, v) in headers) c.setRequestProperty(k, v)
                c.outputStream.use { it.write(body.toString().toByteArray()) }
                val code = c.responseCode
                // Read to the end and not disconnected: the next step then reuses this connection, which
                // saves a whole TLS handshake per step (most of a second on a slow line).
                val text = (if (code in 200..299) c.inputStream else c.errorStream)?.bufferedReader()?.use { it.readText() } ?: ""
                val j = runCatching { JSONObject(text) }.getOrDefault(JSONObject())
                if (code in 200..299) return j
                if (code in BUSY && attempt < RETRY_WAITS.size) {
                    Thread.sleep(RETRY_WAITS[attempt++])
                    continue
                }
                if (code == 400) throw BadRequest(errorText(who, code, j.optJSONObject("error")?.optString("message")))
                throw IOException(errorText(who, code, j.optJSONObject("error")?.optString("message")))
            } catch (e: java.net.SocketTimeoutException) {
                c.disconnect()
                throw IOException("$who didn't answer within 90 seconds. It may be overloaded: try again, or pick another model.")
            }
        }
    }

    class BadRequest(m: String) : IOException(m)

    fun mime(image: String) = if (image.startsWith("/9j/")) "image/jpeg" else "image/png"

    // Every request sends the whole conversation again. Old screens are no use once the screen has
    // changed, and were most of the upload: only the newest picture and the last three lists stay.
    fun slimText(t: String): String = when {
        t.contains("\n\nThe screen now:\n") -> t.substringBefore("\n\nThe screen now:\n") + " (older screen left out)"
        t.startsWith("App: ") -> "(older screen left out)"
        else -> t
    }
    fun hasScreen(t: String) = t.startsWith("App: ") || t.contains("\n\nThe screen now:\n")

    // The provider's own message is kept: a 403 can be a disabled API or region, and a 429 can be a
    // model with no free-tier quota at all ("limit: 0"), which waiting won't fix.
    private fun errorText(who: String, code: Int, msg: String?): String {
        val detail = if (!msg.isNullOrBlank()) " ($who said: ${msg.take(300)})" else ""
        return when (code) {
            401, 403 -> "$who rejected the API key. Check it in the Assistant settings.$detail"
            429 -> "$who says you've hit a rate or quota limit. Wait a minute, or try another model.$detail"
            404 -> "$who doesn't know that model. Pick another one in the Assistant settings.$detail"
            in BUSY -> "$who is busy right now. Try again in a minute, or pick another model."
            else -> "$who error $code${if (!msg.isNullOrBlank()) ": $msg" else ""}"
        }
    }
}

class Anthropic(private val key: String, private val model: String) : Provider {
    override val history = JSONArray()

    override fun user(text: String, image: String?) {
        val content: Any = if (image == null) text else JSONArray().put(picture(image)).put(JSONObject().put("type", "text").put("text", text))
        history.put(JSONObject().put("role", "user").put("content", content))
    }

    private fun picture(image: String) = JSONObject().put("type", "image").put("source",
        JSONObject().put("type", "base64").put("media_type", AiClient.mime(image)).put("data", image))

    private fun slim() {
        var pictures = 0; var lists = 0
        for (i in history.length() - 1 downTo 0) {
            val blocks = history.getJSONObject(i).takeIf { it.optString("role") == "user" }?.optJSONArray("content") ?: continue
            for (k in blocks.length() - 1 downTo 0) {
                val r = blocks.getJSONObject(k).takeIf { it.optString("type") == "tool_result" } ?: continue
                if (r.opt("content") is JSONArray) { if (++pictures > 1) r.put("content", "(older screenshot left out)") }
                else r.optString("content").let { if (AiClient.hasScreen(it) && ++lists > 3) r.put("content", AiClient.slimText(it)) }
            }
        }
    }

    override fun call(system: String, tools: List<ToolDef>): Turn {
        slim()
        val body = JSONObject()
            .put("model", model)
            .put("max_tokens", 16000)
            .put("system", system)
            .put("tools", JSONArray(tools.map {
                JSONObject().put("name", it.name).put("description", it.description)
                    .put("input_schema", JSONObject().put("type", "object").put("properties", it.params).put("required", JSONArray(it.required)))
            }))
            .put("messages", history)
        val j = AiClient.post("https://api.anthropic.com/v1/messages",
            mapOf("x-api-key" to key, "anthropic-version" to "2023-06-01"), body, "Claude")
        val content = j.optJSONArray("content") ?: JSONArray()
        // A refusal can come back with no content; an empty assistant turn would make the next request fail.
        if (content.length() == 0) content.put(JSONObject().put("type", "text").put("text", "(no answer)"))
        history.put(JSONObject().put("role", "assistant").put("content", content))
        if (j.optString("stop_reason") == "refusal") return Turn("Claude declined this request.", emptyList())
        val text = StringBuilder()
        val calls = mutableListOf<ToolCall>()
        for (i in 0 until content.length()) {
            val b = content.getJSONObject(i)
            when (b.optString("type")) {
                "text" -> text.append(b.optString("text")).append('\n')
                "tool_use" -> calls += ToolCall(b.getString("id"), b.getString("name"), b.optJSONObject("input") ?: JSONObject())
            }
        }
        return Turn(text.toString().trim(), calls)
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

    override fun user(text: String, image: String?) {
        val parts = JSONArray().put(JSONObject().put("text", text))
        if (image != null) parts.put(picture(image))
        history.put(JSONObject().put("role", "user").put("parts", parts))
    }

    private fun picture(image: String) = JSONObject().put("inlineData", JSONObject().put("mimeType", AiClient.mime(image)).put("data", image))

    private fun slim() {
        var pictures = 0; var lists = 0
        for (i in history.length() - 1 downTo 0) {
            val parts = history.getJSONObject(i).takeIf { it.optString("role") == "user" }?.optJSONArray("parts") ?: continue
            for (k in parts.length() - 1 downTo 0) {
                val p = parts.getJSONObject(k)
                if (p.has("inlineData")) { if (++pictures > 1) parts.put(k, JSONObject().put("text", "(older screenshot left out)")) }
                val r = p.optJSONObject("functionResponse")?.optJSONObject("response") ?: continue
                r.optString("result").let { if (AiClient.hasScreen(it) && ++lists > 3) r.put("result", AiClient.slimText(it)) }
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

    override fun call(system: String, tools: List<ToolDef>): Turn {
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
            mapOf("x-goog-api-key" to key), body, "Gemini")
        val j = try { ask() } catch (e: AiClient.BadRequest) {
            if (!quick || e.message?.contains("think", true) != true) throw e
            quick = false
            body.remove("generationConfig")
            ask()
        }
        val cand = j.optJSONArray("candidates")?.optJSONObject(0)
        // A candidate can come back with no parts (e.g. MALFORMED_FUNCTION_CALL); an empty model turn
        // in the history would make every later request fail, so it's treated as no answer.
        val parts = cand?.optJSONObject("content")?.optJSONArray("parts")?.takeIf { it.length() > 0 }
        if (parts == null) {
            val why = j.optJSONObject("promptFeedback")?.optString("blockReason")?.takeIf { it.isNotEmpty() }
                ?: cand?.optString("finishReason")?.takeIf { it.isNotEmpty() } ?: "no answer"
            history.put(JSONObject().put("role", "model").put("parts", JSONArray().put(JSONObject().put("text", "(no answer)"))))
            return Turn("Gemini didn't answer ($why).", emptyList())
        }
        history.put(JSONObject().put("role", "model").put("parts", parts))
        val text = StringBuilder()
        val calls = mutableListOf<ToolCall>()
        for (i in 0 until parts.length()) {
            val p = parts.getJSONObject(i)
            if (p.has("text") && !p.optBoolean("thought")) text.append(p.getString("text")).append('\n')
            p.optJSONObject("functionCall")?.let { fc ->
                calls += ToolCall(fc.optString("id", "c$i"), fc.getString("name"), fc.optJSONObject("args") ?: JSONObject())
            }
        }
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
