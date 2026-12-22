package com.ghostprime.connector

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

// The phone → laptop direction: plain HTTP calls to the same token-gated bridge BridgeService polls.
//   POST /task {prompt}          run a task in the Ghost-Prime app; with track: true it answers {id}
//   GET  /task?id=&since=N       how that one is going {state, step, reply, seq, pending}
//   POST /task/stop {id}         stop it
//   GET  /chat?since=N           long-poll for the mirrored chat {seq, messages, mirroring}
//   GET  /confirm                the "Are you sure?" cards waiting {pending:[{id,title,detail}]}
//   POST /confirm {id, accepted} answer one
// All calls block, so they run off the main thread. Only a tracked task can be stopped.
object LaptopApi {
    class HttpError(val code: Int, msg: String) : Exception(msg)

    data class ChatMessage(val role: String, val content: String)
    data class ChatState(val seq: Int, val messages: List<ChatMessage>, val mirroring: Boolean)
    data class Confirm(val id: Int, val title: String, val detail: String)

    private fun enc(s: String) = URLEncoder.encode(s, "UTF-8")

    private fun url(c: Context, path: String, query: String = ""): URL {
        val q = if (query.isEmpty()) "" else "&$query"
        return URL("http://${Prefs.host(c)}:${Prefs.port(c)}$path?token=${enc(Prefs.token(c))}$q")
    }

    private fun request(u: URL, method: String, body: JSONObject?, readTimeoutMs: Int): String {
        val conn = (u.openConnection() as HttpURLConnection).apply {
            connectTimeout = 8000
            readTimeout = readTimeoutMs
            requestMethod = method
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json")
            }
        }
        try {
            if (body != null) conn.outputStream.use { it.write(body.toString().toByteArray()) }
            val code = conn.responseCode
            if (code !in 200..299) {
                val why = when (code) {
                    403 -> "wrong token: pair again on the Connection tab"
                    404 -> "the laptop app is too old for this (update Ghost-Prime)"
                    503 -> "Ghost-Prime has no window open on the laptop"
                    else -> "the laptop answered HTTP $code"
                }
                throw HttpError(code, why)
            }
            return conn.inputStream.bufferedReader().use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }

    fun sendTask(c: Context, prompt: String) {
        request(url(c, "/task"), "POST", JSONObject().put("prompt", prompt), 15000)
    }

    data class Progress(val state: String, val step: String, val reply: String, val seq: Int, val pending: List<Confirm>)

    /** Hands over a task to follow. Null: an older laptop app took it, but can't report back. */
    fun give(c: Context, prompt: String, instant: Boolean): String? =
        JSONObject(request(url(c, "/task"), "POST", JSONObject().put("prompt", prompt).put("track", true).put("style", if (instant) "instant" else "talk"), 15000))
            .optString("id").ifEmpty { null }

    // Answers at once when there is news since `since`, else after about 2 s.
    fun follow(c: Context, id: String, since: Int): Progress {
        val j = JSONObject(request(url(c, "/task", "id=${enc(id)}&since=$since"), "GET", null, 10000))
        return Progress(j.optString("state"), j.optString("step"), j.optString("reply"), j.optInt("seq"), confirmsIn(j))
    }

    fun stop(c: Context, id: String) { request(url(c, "/task/stop"), "POST", JSONObject().put("id", id), 5000) }

    // Holds up to 25 s on the laptop side until something newer than `since` exists.
    fun chat(c: Context, since: Int): ChatState {
        val j = JSONObject(request(url(c, "/chat", "since=$since"), "GET", null, 35000))
        val arr = j.optJSONArray("messages") ?: JSONArray()
        val list = ArrayList<ChatMessage>(arr.length())
        for (i in 0 until arr.length()) {
            val m = arr.optJSONObject(i) ?: continue
            val content = m.optString("content", "")
            if (content.isBlank()) continue
            list.add(ChatMessage(m.optString("role", "assistant"), content))
        }
        return ChatState(j.optInt("seq", 0), list, j.optBoolean("mirroring", false))
    }

    fun confirms(c: Context): List<Confirm> = confirmsIn(JSONObject(request(url(c, "/confirm"), "GET", null, 8000)))

    private fun confirmsIn(j: JSONObject): List<Confirm> {
        val arr = j.optJSONArray("pending") ?: JSONArray()
        return (0 until arr.length()).mapNotNull { i ->
            arr.optJSONObject(i)?.let { Confirm(it.optInt("id"), it.optString("title"), it.optString("detail")) }
        }
    }

    fun answer(c: Context, id: Int, accepted: Boolean) {
        request(url(c, "/confirm"), "POST", JSONObject().put("id", id).put("accepted", accepted), 8000)
    }
}
