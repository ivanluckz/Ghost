package dev.blaise.leonis.remote

import android.util.Log
import java.io.IOException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import okhttp3.Call
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody

/**
 * ntfy over OkHttp (S3 §9 "Transport"). Publishing sends only the sealed body with
 * `X-Firebase: no` and `Cache: yes` (no Title or Tags, so nothing readable leaves the phone).
 * The stream is `GET /{topic}/json?since=…`, reconnecting with backoff 2 s ×2 up to 120 s with
 * jitter; no bytes for 120 s (ntfy sends keepalives every 45 s) counts as stalled.
 * Logs print `topic=<first 4 chars>…` only.
 */
class RelayClient(private val server: () -> String) : RelayTransport {
    private val http = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(30, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .build()
    private val streamHttp = http.newBuilder().readTimeout(120, TimeUnit.SECONDS).build()
    private val text = "text/plain; charset=utf-8".toMediaType()

    private fun base(): HttpUrl {
        val s = server()
        require(Pairing.isHttpsServer(s)) { "the relay server must be an https:// URL" }
        return s.trimEnd('/').toHttpUrl()
    }

    private fun topicUrl(topic: String, since: String, poll: Boolean): HttpUrl =
        base().newBuilder().addPathSegment(topic).addPathSegment("json").apply {
            if (poll) addQueryParameter("poll", "1")
            addQueryParameter("since", since)
        }.build()

    override fun publish(topic: String, body: String) {
        val req = Request.Builder()
            .url(base().newBuilder().addPathSegment(topic).build())
            .header("X-Firebase", "no")
            .header("Cache", "yes")
            .post(body.toRequestBody(text))
            .build()
        http.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw RelayHttpException(r.code)
        }
    }

    override fun poll(topic: String, since: String): List<NtfyEvent> {
        val req = Request.Builder().url(topicUrl(topic, since, poll = true)).get().build()
        http.newCall(req).execute().use { r ->
            if (!r.isSuccessful) throw RelayHttpException(r.code)
            val body = r.body ?: return emptyList()
            return body.string().lineSequence().mapNotNull { NtfyEvent.parse(it) }.filter { it.event == "message" }.toList()
        }
    }

    override fun subscribe(
        topic: String, since: String, onMessage: (NtfyEvent) -> Unit, onConnected: (Boolean) -> Unit,
    ): RelayTransport.Subscription {
        val closed = AtomicBoolean(false)
        var call: Call? = null
        val thread = Thread({
            var last = since
            var backoff = 2_000L
            while (!closed.get()) {
                try {
                    val c = streamHttp.newCall(Request.Builder().url(topicUrl(topic, last, poll = false)).get().build())
                    call = c
                    c.execute().use { r ->
                        if (!r.isSuccessful) throw RelayHttpException(r.code)
                        val src = r.body?.source() ?: throw IOException("no body")
                        onConnected(true)
                        backoff = 2_000L
                        Log.i(TAG, "relay: stream open topic=${Redact.topic(topic)}")
                        while (!closed.get()) {
                            val line = src.readUtf8Line() ?: break
                            val ev = NtfyEvent.parse(line) ?: continue
                            if (ev.event != "message") continue          // open / keepalive
                            if (ev.id.isNotEmpty()) last = ev.id
                            onMessage(ev)
                        }
                    }
                } catch (e: Exception) {
                    if (closed.get()) break
                    val why = if (e is RelayHttpException) "HTTP ${e.code}" else e.javaClass.simpleName
                    Log.i(TAG, "relay: stream dropped ($why) topic=${Redact.topic(topic)}")
                    if (e is RelayHttpException && e.code == 429) backoff = maxOf(backoff, 120_000L)
                }
                if (closed.get()) break
                onConnected(false)
                try {
                    Thread.sleep(backoff + (Math.random() * backoff * 0.3).toLong())
                } catch (e: InterruptedException) {
                    break
                }
                backoff = minOf(backoff * 2, 120_000L)
            }
        }, "leonis-stream")
        thread.isDaemon = true
        thread.start()
        return RelayTransport.Subscription {
            closed.set(true)
            call?.cancel()
            thread.interrupt()
        }
    }

    override fun accountRemaining(): Int? {
        val req = Request.Builder().url(base().newBuilder().addPathSegment("v1").addPathSegment("account").build()).get().build()
        return try {
            http.newCall(req).execute().use { r -> if (r.isSuccessful) r.body?.string()?.let(Budget::parseAccount) else null }
        } catch (e: IOException) {
            null
        }
    }

    companion object {
        private const val TAG = "leonis"
    }
}
