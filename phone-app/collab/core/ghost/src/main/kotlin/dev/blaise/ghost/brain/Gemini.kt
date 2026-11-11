package dev.blaise.ghost.brain

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonArray
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put

/** A tool the model may call: JSON-schema-ish params (type, description, enum, properties) the way Ghost's client declares them. */
@Serializable
data class ToolDef(val name: String, val description: String, val params: JsonObject = JsonObject(emptyMap()), val required: List<String> = emptyList())

data class ToolCall(val id: String, val name: String, val args: JsonObject)

data class ToolResult(val id: String, val name: String, val text: String, val imageBase64: String? = null, val error: Boolean = false)

data class Turn(val text: String, val calls: List<ToolCall>)

/** One conversation with a model: user turns in, model turns out, tool results back. */
interface Provider {
    fun user(text: String, imageBase64: String? = null)
    fun call(system: String, tools: List<ToolDef>): Turn
    fun results(results: List<ToolResult>)
}

/** A failed HTTP exchange with the model service: the code and whatever the server said. */
class GeminiError(val code: Int, val serverMessage: String?) : Exception("gemini $code: $serverMessage")

/** Which failures are worth another try (busy servers), and how long to wait between tries. */
object Retry {
    val BUSY = setOf(500, 502, 503, 504, 529)
    val WAITS_MS = longArrayOf(2000, 5000, 10000)
    fun shouldRetry(code: Int, attempt: Int): Boolean = code in BUSY && attempt < WAITS_MS.size
}

/**
 * The Gemini generateContent wire format, with no I/O: builds request bodies, parses replies, keeps
 * the history. Ported from Ghost's phone app (vendor/ghost/phone-app …/AiClient.kt, Gemini class):
 * model turns go back into the history exactly as received, thought signatures included.
 */
class GeminiProtocol(private val model: String) {
    val history: MutableList<JsonObject> = mutableListOf()

    fun url(stream: Boolean = false): String =
        "https://generativelanguage.googleapis.com/v1beta/models/$model:" + if (stream) "streamGenerateContent?alt=sse" else "generateContent"

    fun userTurn(text: String, imageBase64: String?): JsonObject = buildJsonObject {
        put("role", "user")
        put("parts", buildJsonArray {
            add(buildJsonObject { put("text", text) })
            if (imageBase64 != null) add(buildJsonObject { put("inlineData", buildJsonObject { put("mimeType", "image/jpeg"); put("data", imageBase64) }) })
        })
    }

    fun requestBody(system: String, tools: List<ToolDef>): JsonObject = buildJsonObject {
        put("systemInstruction", buildJsonObject { put("parts", buildJsonArray { add(buildJsonObject { put("text", system) }) }) })
        put("contents", JsonArray(history))
        if (tools.isNotEmpty()) put("tools", buildJsonArray {
            add(buildJsonObject {
                put("functionDeclarations", buildJsonArray {
                    for (t in tools) add(buildJsonObject {
                        put("name", t.name)
                        put("description", t.description)
                        if (t.params.isNotEmpty()) put("parameters", schema(buildJsonObject {
                            put("type", "object"); put("properties", t.params); put("required", JsonArray(t.required.map { JsonPrimitive(it) }))
                        }))
                    })
                })
            })
        })
    }

    /** Gemini's schema types are upper-case enum names. */
    private fun schema(s: JsonObject): JsonObject = buildJsonObject {
        put("type", (s["type"]?.jsonPrimitive?.content ?: "object").uppercase())
        s["description"]?.let { put("description", it) }
        s["enum"]?.let { put("enum", it) }
        s["items"]?.let { put("items", schema(it.jsonObject)) }
        s["properties"]?.jsonObject?.let { props -> put("properties", buildJsonObject { for ((k, v) in props) put(k, schema(v.jsonObject)) }) }
        s["required"]?.jsonArray?.takeIf { it.isNotEmpty() }?.let { put("required", it) }
    }

    /**
     * Reads one reply, appends the model turn to the history and returns what the model said and
     * wants done. A reply with no parts (blocked, malformed call) becomes a "(no answer)" model turn so
     * the history stays valid for the next request.
     */
    fun parseReply(body: JsonObject): Turn {
        val cand = body["candidates"]?.jsonArray?.firstOrNull()?.jsonObject
        val parts = cand?.get("content")?.jsonObject?.get("parts")?.jsonArray?.takeIf { it.isNotEmpty() }
        if (parts == null) {
            val why = body["promptFeedback"]?.jsonObject?.get("blockReason")?.jsonPrimitive?.content?.takeIf { it.isNotEmpty() }
                ?: cand?.get("finishReason")?.jsonPrimitive?.content?.takeIf { it.isNotEmpty() } ?: "no answer"
            history += buildJsonObject { put("role", "model"); put("parts", buildJsonArray { add(buildJsonObject { put("text", "(no answer)") }) }) }
            return Turn("Ghost couldn't find an answer ($why).", emptyList())
        }
        history += buildJsonObject { put("role", "model"); put("parts", parts) }
        val text = StringBuilder()
        val calls = mutableListOf<ToolCall>()
        parts.forEachIndexed { i, el ->
            val p = el.jsonObject
            val thought = p["thought"]?.jsonPrimitive?.booleanOrNull == true
            p["text"]?.jsonPrimitive?.content?.takeIf { !thought }?.let { text.append(it).append('\n') }
            p["functionCall"]?.jsonObject?.let { fc ->
                val name = fc["name"]?.jsonPrimitive?.content ?: return@let // a nameless call cannot be run or answered
                calls += ToolCall(fc["id"]?.jsonPrimitive?.content ?: "c$i", name, fc["args"]?.jsonObject ?: JsonObject(emptyMap()))
            }
        }
        return Turn(text.toString().trim(), calls)
    }

    /** Tool results as the next user turn: functionResponse parts, then any images as inlineData. */
    fun resultsTurn(results: List<ToolResult>): JsonObject = buildJsonObject {
        put("role", "user")
        put("parts", buildJsonArray {
            for (r in results) add(buildJsonObject {
                put("functionResponse", buildJsonObject {
                    put("name", r.name)
                    if (!r.id.matches(SYNTHETIC_ID)) put("id", r.id)
                    put("response", buildJsonObject { put(if (r.error) "error" else "result", r.text) })
                })
            })
            for (r in results) r.imageBase64?.let { add(buildJsonObject { put("inlineData", buildJsonObject { put("mimeType", "image/jpeg"); put("data", it) }) }) }
        })
    }

    /** What Ghost says when the service fails, in its own voice; the server's words are kept for the log. */
    fun errorText(code: Int, serverMessage: String?): String = when {
        isKeyError(code, serverMessage) -> "The key was turned away. Check it in Ghost's settings."
        code == 400 -> "The thinking service didn't understand the request (400)."
        code == 0 -> "I can't reach the internet right now. Check the connection and try again."
        else -> errorTextByCode(code)
    }

    private fun errorTextByCode(code: Int): String = when (code) {
        429 -> "I've used up today's free thinking for now. Try again in a little while."
        404 -> "That model isn't available. Pick another in Ghost's settings."
        in Retry.BUSY -> "The thinking service is busy. One more try in a moment."
        else -> "Something went wrong talking to the thinking service ($code)."
    }

    companion object {
        private val SYNTHETIC_ID = Regex("c\\d+")

        /** 401/403, or the service's 400 "API key not valid": the key, not the request, is the problem. */
        fun isKeyError(code: Int, serverMessage: String?): Boolean =
            code == 401 || code == 403 || (code == 400 && serverMessage?.contains("API key", ignoreCase = true) == true)
    }
}

private fun JsonObject.isNotEmpty() = this.keys.isNotEmpty()
private fun JsonArray.isNotEmpty() = this.size > 0
@Suppress("unused") private fun JsonElement.asObject() = this.jsonObject
