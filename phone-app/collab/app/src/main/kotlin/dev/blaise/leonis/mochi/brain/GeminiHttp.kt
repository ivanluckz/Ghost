package dev.blaise.leonis.mochi.brain

import dev.blaise.mochi.brain.GeminiError
import dev.blaise.mochi.brain.GeminiProtocol
import dev.blaise.mochi.brain.Provider
import dev.blaise.mochi.brain.Retry
import dev.blaise.mochi.brain.ToolDef
import dev.blaise.mochi.brain.ToolResult
import dev.blaise.mochi.brain.Turn
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.IOException
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit

/** One POST to the model service with Ghost's retry policy for busy servers; key and quota errors come straight back. */
class GeminiHttp(private val key: () -> String?, private val client: OkHttpClient = SHARED) {
    private val json = Json { ignoreUnknownKeys = true }
    @Volatile private var current: okhttp3.Call? = null
    @Volatile private var cancelled = false

    /** Stop: drops the request in flight and any retry wait. */
    fun cancel() { cancelled = true; current?.cancel() }
    fun rearm() { cancelled = false }

    fun post(url: String, body: JsonObject): JsonObject {
        val k = key() ?: throw GeminiError(401, "no key")
        var attempt = 0
        while (true) {
            val req = Request.Builder().url(url).header("x-goog-api-key", k).post(body.toString().toRequestBody(JSON)).build()
            if (cancelled) throw GeminiError(0, "cancelled")
            val (code, text) = try {
                val call = client.newCall(req).also { current = it }
                call.execute().use { r -> r.code to (r.body?.string() ?: "") }
            } catch (e: SocketTimeoutException) {
                throw GeminiError(504, "no answer within 90 seconds")
            } catch (e: IOException) {
                throw GeminiError(0, e.message ?: e.javaClass.simpleName)
            }
            val parsed = runCatching { json.parseToJsonElement(text).jsonObject }.getOrDefault(JsonObject(emptyMap()))
            if (code in 200..299) return parsed
            if (Retry.shouldRetry(code, attempt)) {
                val until = System.currentTimeMillis() + Retry.WAITS_MS[attempt++]
                while (!cancelled && System.currentTimeMillis() < until) Thread.sleep(200)
                continue
            }
            throw GeminiError(code, parsed["error"]?.jsonObject?.get("message")?.jsonPrimitive?.content?.take(300))
        }
    }

    private companion object {
        val JSON = "application/json".toMediaType()
        /** One client for the whole app: a 2 GB phone should not hold a connection pool per question. */
        val SHARED: OkHttpClient by lazy { OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(90, TimeUnit.SECONDS).build() }
    }
}

/** The Provider the agent talks to: GeminiProtocol for the shapes, GeminiHttp for the wire. */
class GeminiProvider(model: String, private val http: GeminiHttp) : Provider {
    private val protocol = GeminiProtocol(model)

    override fun user(text: String, imageBase64: String?) { protocol.history += protocol.userTurn(text, imageBase64) }

    override fun call(system: String, tools: List<ToolDef>): Turn = protocol.parseReply(http.post(protocol.url(), protocol.requestBody(system, tools)))

    override fun results(results: List<ToolResult>) { protocol.history += protocol.resultsTurn(results) }

    fun errorText(e: GeminiError): String = protocol.errorText(e.code, e.serverMessage)

    fun cancel() = http.cancel()
    fun rearm() = http.rearm()

    /** How many turns so far; the sheet resets the conversation after 30 quiet minutes. */
    val turns: Int get() = protocol.history.size
}
