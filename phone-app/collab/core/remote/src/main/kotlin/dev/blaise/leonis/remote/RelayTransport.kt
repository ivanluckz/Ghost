package dev.blaise.leonis.remote

import java.io.IOException

/** An HTTP failure from the relay server; 429 is ntfy's rate limit. */
class RelayHttpException(val code: Int) : IOException("relay server answered HTTP $code")

/**
 * The ntfy relay, behind an interface so the session can be tested offline (`FakeTransport` lives
 * in the tests; the app's `RelayClient` uses OkHttp). Every call blocks and may throw IOException;
 * the app calls them on its one relay thread. Implementations log topics as [Redact.topic] only.
 */
interface RelayTransport {
    /** `POST {server}/{topic}` with the body text and `X-Firebase: no`, `Cache: yes`; no Title or Tags. */
    fun publish(topic: String, body: String)

    /** `GET {server}/{topic}/json?poll=1&since=<since>`: the cached messages, then return. */
    fun poll(topic: String, since: String): List<NtfyEvent>

    /**
     * `GET {server}/{topic}/json?since=<since>` as a stream, reconnecting with backoff until closed.
     * `onMessage` gets `event == "message"` lines only; `onConnected` reports the stream's state.
     */
    fun subscribe(topic: String, since: String, onMessage: (NtfyEvent) -> Unit, onConnected: (Boolean) -> Unit): Subscription

    /** `stats.messages_remaining` from `GET {server}/v1/account` (free), or null when unknown. */
    fun accountRemaining(): Int?

    fun interface Subscription {
        fun close()
    }
}
