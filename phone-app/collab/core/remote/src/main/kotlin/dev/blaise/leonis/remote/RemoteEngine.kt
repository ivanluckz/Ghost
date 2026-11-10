package dev.blaise.leonis.remote

import java.security.SecureRandom

/** Where the engine's effects land (the app: KeyVault, notifications, the Compose state). */
interface EngineHost {
    fun persist(p: Persisted)
    fun notify(n: PhoneNotification)
    fun cancelNotification(tag: String)
    fun onState(s: State) {}
    fun onConnected(connected: Boolean) {}
    /** Never gets keys, whole topics or message contents. */
    fun log(message: String) {}
}

/**
 * Runs [RemoteSession] against a [RelayTransport]: applies each step, runs its effects in order
 * (Persist before Publish, so seqs are reserved before sending), and keeps one inbound stream open
 * on the state's topic while anyone holds it. Not thread-safe: every call, and every callback
 * handed to `post`, must run on one thread (the app's relay executor).
 */
class RemoteEngine(
    initial: State,
    private val transport: RelayTransport,
    private val host: EngineHost,
    private val post: (() -> Unit) -> Unit,
    private val clock: () -> Long = System::currentTimeMillis,
    private val random: SecureRandom = RelayCrypto.random,
    /** v2 P6: the direct LAN link (null: ntfy only). Its callbacks dispatch LanState / LanMessage. */
    private val lan: LanConnector? = null,
    /** v2 P6: runs the desktop's device commands; "unsupported" until the next phase. */
    private val devices: DeviceCommandHandler = UnsupportedDeviceHandler,
) {
    var state: State = initial
        private set

    private val queue = ArrayDeque<Event>()
    private var draining = false
    private var holds = 0
    private var sub: RelayTransport.Subscription? = null
    private var subTopic: String? = null

    val streaming: Boolean get() = sub != null

    fun dispatch(event: Event) {
        queue.addLast(event)
        if (draining) return
        draining = true
        try {
            while (queue.isNotEmpty()) step(queue.removeFirst())
        } finally {
            draining = false
        }
        ensureStream()
        host.onState(state)
    }

    /** Keep the inbound stream open (the app on screen, or RelayService). */
    fun hold() {
        holds++
        ensureStream()
    }

    fun release() {
        holds = maxOf(0, holds - 1)
        ensureStream()
    }

    /** One `poll=1` read of the inbound topic (the 15-min job); skipped while the stream is open. */
    fun pollOnce(): Int {
        val topic = RemoteSession.inboundTopic(state) ?: return 0
        if (subTopic == topic) return 0
        val events = try {
            transport.poll(topic, state.since ?: "10m")
        } catch (e: Exception) {
            host.log("relay: poll failed (${reason(e)}) topic=${Redact.topic(topic)}")
            return -1
        }
        var n = 0
        for (ev in events) {
            val body = ev.message ?: continue
            if (ev.event != "message") continue
            dispatch(Event.Body(body, ev.id.ifEmpty { null }, clock()))
            n++
        }
        return n
    }

    private fun step(e: Event) {
        if ((e is Event.Send || e is Event.Resend) && state.phase == Phase.PAIRED) {
            val now = clock()
            if (Budget.needsServerCheck(state.budget, now)) {
                val remaining = try { transport.accountRemaining() } catch (x: Exception) { null }
                apply(RemoteSession.reduce(state, Event.ServerBudget(remaining, now)))
            }
        }
        apply(RemoteSession.reduce(state, e))
    }

    private fun apply(step: Step) {
        state = step.state
        for (eff in step.effects) when (eff) {
            is Effect.Persist -> host.persist(eff.persisted)
            is Effect.Notify -> host.notify(eff.notification)
            is Effect.CancelNotify -> host.cancelNotification(eff.tag)
            is Effect.Publish -> publish(eff)
            is Effect.LanHello -> lan?.offer(eff.addrs, eff.port, eff.epoch)
            is Effect.RunDevice -> {
                val outcome = try { devices.handle(eff.cmd, eff.args) } catch (e: Exception) { DeviceOutcome(false, error = "failed: ${e.javaClass.simpleName}") }
                queue.addLast(Event.DeviceDone(eff.id, outcome, eff.viaLan, clock()))
            }
        }
    }

    private fun publish(p: Effect.Publish) {
        // v2 P6: LAN first; a failed LAN write falls back to ntfy.
        if (state.lanUp && LinkSelector.select(lanUp = lan?.connected == true, relayUp = true) == Link.LAN && lan?.send(p.json) == true) {
            host.log("relay: sent seq=${p.seq} over the LAN")
            return
        }
        try {
            val bodies = Chunker.sealPayload(Chunker.pack(p.json), Dir.PHONE, p.seq, p.ts, p.key, random = random)
            for (b in bodies) transport.publish(p.topic, b)
            host.log("relay: sent seq=${p.seq} chunks=${bodies.size} topic=${Redact.topic(p.topic)}")
        } catch (e: Exception) {
            host.log("relay: publish failed (${reason(e)}) topic=${Redact.topic(p.topic)}")
            queue.addLast(Event.PublishFailed(p.purpose, p.requestId, reason(e)))
        }
    }

    private fun ensureStream() {
        val want = if (holds > 0) RemoteSession.inboundTopic(state) else null
        if (want == subTopic) return
        sub?.close()
        sub = null
        subTopic = null
        if (want == null) {
            host.onConnected(false)
            return
        }
        subTopic = want
        host.log("relay: following topic=${Redact.topic(want)}")
        sub = transport.subscribe(
            want, state.since ?: "10m",
            onMessage = { ev -> post { onNtfy(want, ev) } },
            onConnected = { c -> post { if (subTopic == want) host.onConnected(c) } },
        )
    }

    private fun onNtfy(topic: String, ev: NtfyEvent) {
        if (topic != subTopic) return
        val body = ev.message ?: return
        dispatch(Event.Body(body, ev.id.ifEmpty { null }, clock()))
    }

    companion object {
        fun reason(e: Exception): String = when {
            e is RelayHttpException && e.code == 429 -> "rate limited by the relay server"
            e is RelayHttpException -> "relay server HTTP ${e.code}"
            e is TooLarge -> "message too long"
            e is java.io.IOException -> "network"
            else -> e.javaClass.simpleName
        }
    }
}
