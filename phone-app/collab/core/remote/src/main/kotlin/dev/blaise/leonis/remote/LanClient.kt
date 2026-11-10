package dev.blaise.leonis.remote

import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.Socket
import java.util.concurrent.Executors
import java.util.concurrent.ScheduledExecutorService
import java.util.concurrent.ScheduledFuture
import java.util.concurrent.TimeUnit
import kotlinx.serialization.json.JsonElement

/**
 * The phone's end of the LAN link (v2 P6), plain java.net so it runs on the CI JVM. On `offer` it
 * tries each address in turn (1.5 s connect timeout), does the handshake, then reads frames on its
 * own thread and hands each authenticated host message to `onMessage`. Keepalives every 15 s; 45 s
 * of silence drops the link; a dropped link retries with backoff (5 s doubling to 5 min) until a
 * new `lan_hello` or `close`. Callbacks run on the LAN threads: the app posts them to its relay thread.
 */
class LanClient(
    private val session: () -> DirectionKeys?,
    private val device: String,
    private val onMessage: (JsonElement) -> Unit,
    private val onState: (Boolean) -> Unit,
    private val log: (String) -> Unit = {},
    private val clock: () -> Long = System::currentTimeMillis,
    private val connectTimeoutMs: Int = 1_500,
    private val idleMs: Int = 45_000,
    private val keepaliveMs: Long = 15_000,
) : LanConnector {
    private val exec: ScheduledExecutorService = Executors.newSingleThreadScheduledExecutor { r -> Thread(r, "leonis-lan").apply { isDaemon = true } }
    private val lock = Any()
    private var sock: Socket? = null
    private var out: OutputStream? = null
    private var keys: DirectionKeys? = null
    private var outSeq = 0L
    private var offered: Triple<List<String>, Int, Long>? = null
    private var generation = 0
    private var backoffMs = 5_000L
    private var keepalive: ScheduledFuture<*>? = null
    @Volatile private var up = false
    @Volatile private var closed = false

    override val connected: Boolean get() = up

    override fun offer(addrs: List<String>, port: Int, epoch: Long) {
        synchronized(lock) {
            if (closed) return
            val same = offered?.let { it.first == addrs && it.second == port && it.third == epoch } ?: false
            if (same && (up || sock != null)) return
            offered = Triple(addrs, port, epoch)
            backoffMs = 5_000L
            generation++
        }
        exec.execute { attempt() }
    }

    private fun attempt() {
        val (addrs, port, _) = synchronized(lock) { offered } ?: return
        val gen = synchronized(lock) { generation }
        disconnect("new offer", notify = true)
        val sessionKeys = session() ?: return
        for (a in addrs) {
            if (closed || gen != synchronized(lock) { generation }) return
            val s = Socket()
            try {
                s.connect(InetSocketAddress(a, port), connectTimeoutMs)
                s.tcpNoDelay = true
                s.soTimeout = idleMs
                if (handshake(s, sessionKeys)) {
                    log("lan: connected to ${a}:$port")
                    val t = Thread({ readLoop(s, gen) }, "leonis-lan-read").apply { isDaemon = true }
                    t.start()
                    return
                }
                s.close()
            } catch (e: IOException) {
                log("lan: ${a}:$port unreachable (${e.javaClass.simpleName})")
                try { s.close() } catch (ignored: IOException) {}
            }
        }
        retryLater(gen)
    }

    private fun handshake(s: Socket, sessionKeys: DirectionKeys): Boolean {
        val input = s.getInputStream()
        val reader = FrameReader()
        val queued = ArrayDeque<ByteArray>()
        val hostNonce = readFrame(input, reader, queued)?.let { LanWire.hostNonce(it) } ?: return false
        val phoneNonce = ByteArray(LanWire.NONCE).also { RelayCrypto.random.nextBytes(it) }
        val k = LanWire.lanKeys(sessionKeys, hostNonce, phoneNonce)
        val auth = RelayJson.encode(PhoneMessage.LanAuth(device.take(80).ifEmpty { "Android phone" }))
        val o = s.getOutputStream()
        synchronized(lock) {
            keys = k
            outSeq = 1
            o.write(LanWire.frame(LanWire.authPayload(phoneNonce, LanWire.seal(auth, Dir.PHONE, 1, clock(), k.keyP2H))))
            o.flush()
        }
        // The host answers `lan_ready` under its LAN key; anything else means our session is not its session.
        var guard = GuardState()
        val first = readFrame(input, reader, queued) ?: return false
        val (g, r) = ReplayGuard.accept(guard, Dir.HOST, k.keyH2P, String(first, Charsets.UTF_8), clock())
        guard = g
        if (r !is GuardResult.Received || RelayJson.decodeHost(r.message) !is HostMessage.LanReady) return false
        synchronized(lock) {
            sock = s
            out = o
            pendingReader = reader
            pendingGuard = guard
            pendingFrames = queued.toList()
            backoffMs = 5_000L
            up = true
            keepalive = exec.scheduleWithFixedDelay({ write(ByteArray(0)) }, keepaliveMs, keepaliveMs, TimeUnit.MILLISECONDS)
        }
        onState(true)
        return true
    }

    private var pendingReader: FrameReader? = null
    private var pendingGuard: GuardState = GuardState()
    private var pendingFrames: List<ByteArray> = emptyList()

    /** The next non-keepalive frame; frames that arrived with it wait in `queued`. */
    private fun readFrame(input: InputStream, reader: FrameReader, queued: ArrayDeque<ByteArray>): ByteArray? {
        val buf = ByteArray(8192)
        while (queued.isEmpty()) {
            val n = input.read(buf)
            if (n < 0) return null
            queued.addAll(reader.push(buf, n).filter { it.isNotEmpty() })
        }
        return queued.removeFirst()
    }

    private fun readLoop(s: Socket, gen: Int) {
        val reader = synchronized(lock) { pendingReader } ?: FrameReader()
        var guard = synchronized(lock) { pendingGuard }
        val key = synchronized(lock) { keys?.keyH2P } ?: return
        val early = synchronized(lock) { pendingFrames.also { pendingFrames = emptyList() } }
        val buf = ByteArray(64 * 1024)
        fun handle(f: ByteArray) {
            if (f.isEmpty()) return
            val (g, r) = ReplayGuard.accept(guard, Dir.HOST, key, String(f, Charsets.UTF_8), clock())
            guard = g
            if (r is GuardResult.Received) onMessage(r.message)
        }
        try {
            early.forEach { handle(it) }
            val input = s.getInputStream()
            while (!closed) {
                val n = input.read(buf)
                if (n < 0) break
                reader.push(buf, n).forEach { handle(it) }
            }
        } catch (e: IOException) {
            log("lan: link lost (${e.javaClass.simpleName})")
        }
        if (synchronized(lock) { sock === s }) {
            disconnect("closed", notify = true)
            retryLater(gen)
        }
    }

    private fun retryLater(gen: Int) {
        if (closed) return
        val wait = synchronized(lock) { backoffMs.also { backoffMs = minOf(5 * 60_000L, backoffMs * 2) } }
        exec.schedule({ if (gen == synchronized(lock) { generation }) attempt() }, wait, TimeUnit.MILLISECONDS)
    }

    private fun write(payload: ByteArray): Boolean = synchronized(lock) {
        val o = out ?: return false
        try {
            o.write(LanWire.frame(payload))
            o.flush()
            true
        } catch (e: IOException) {
            try { sock?.close() } catch (ignored: IOException) {}
            false
        }
    }

    override fun send(json: String): Boolean {
        val body = synchronized(lock) {
            val k = keys ?: return false
            if (!up) return false
            outSeq += 1
            LanWire.seal(json, Dir.PHONE, outSeq, clock(), k.keyP2H)
        }
        return write(body.toByteArray(Charsets.UTF_8))
    }

    private fun disconnect(why: String, notify: Boolean) {
        val was: Boolean
        synchronized(lock) {
            was = up
            up = false
            keepalive?.cancel(false)
            keepalive = null
            try { sock?.close() } catch (ignored: IOException) {}
            sock = null
            out = null
            keys = null
        }
        if (was) log("lan: disconnected ($why)")
        if (was && notify) onState(false)
    }

    override fun close() {
        closed = true
        disconnect("closed", notify = true)
        exec.shutdownNow()
    }
}
