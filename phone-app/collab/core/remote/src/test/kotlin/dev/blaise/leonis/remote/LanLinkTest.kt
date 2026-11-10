package dev.blaise.leonis.remote

import java.net.InetAddress
import java.net.ServerSocket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.TimeUnit
import kotlin.concurrent.thread
import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** v2 P6: the LAN link's frame codec, keys, link selection, client and reducer wiring. */
class LanLinkTest {
    private val now = 1_790_000_000_000L
    private val sk = Fixture.sessionKeys
    private val lanV = Fixture.obj("lan")

    @Test
    fun `frames decode however the bytes are split, with keepalives`() {
        val all = LanWire.frame("hello".toByteArray()) + LanWire.frame(ByteArray(0)) + LanWire.frame("world!".toByteArray())
        for (step in listOf(1, 3, 7, all.size)) {
            val r = FrameReader()
            val got = ArrayList<String>()
            var i = 0
            while (i < all.size) {
                got.addAll(r.push(all.copyOfRange(i, minOf(all.size, i + step))).map { String(it) })
                i += step
            }
            assertEquals(listOf("hello", "", "world!"), got, "step $step")
            assertEquals(0, r.buffered)
        }
    }

    @Test
    fun `an oversized frame length is refused`() {
        val big = byteArrayOf(0x7f, 0, 0, 0)
        assertFailsWith<FrameTooLarge> { FrameReader().push(big) }
    }

    @Test
    fun `link selection prefers the LAN and keeps device messages off ntfy unless allowed`() {
        assertEquals(Link.LAN, LinkSelector.select(lanUp = true, relayUp = true))
        assertEquals(Link.NTFY, LinkSelector.select(lanUp = false, relayUp = true))
        assertEquals(Link.NONE, LinkSelector.select(lanUp = false, relayUp = false))
        assertEquals(Link.NONE, LinkSelector.select(lanUp = false, relayUp = true, deviceOnly = true))
        assertEquals(Link.NTFY, LinkSelector.select(lanUp = false, relayUp = true, deviceOnly = true, relayAllowed = true))
    }

    @Test
    fun `lan vectors - keys, the exact auth frame, and the ready message`() {
        val hostNonce = Fixture.hex(lanV, "hostNonce")
        val phoneNonce = Fixture.hex(lanV, "phoneNonce")
        val k = LanWire.lanKeys(sk, hostNonce, phoneNonce)
        assertEquals(Fixture.str(lanV, "keyH2P"), Hex.encode(k.keyH2P))
        assertEquals(Fixture.str(lanV, "keyP2H"), Hex.encode(k.keyP2H))
        val authJson = lanV.getValue("auth").toString()
        val body = LanWire.seal(authJson, Dir.PHONE, 1, now, k.keyP2H, Fixture.hex(lanV, "authNonce"))
        assertEquals(Fixture.str(lanV, "authBody"), body)
        assertEquals(Fixture.str(lanV, "authFrame"), Hex.encode(LanWire.frame(LanWire.authPayload(phoneNonce, body))))
        assertIs<PhoneMessage.LanAuth>(RelayJson.decodePhone(lanV.getValue("auth")))
        // The ready body may be deflated (zlib builds differ), so it is opened rather than reproduced.
        val readyFrame = FrameReader().push(Hex.decode(Fixture.str(lanV, "readyFrame"))).single()
        val (_, r) = ReplayGuard.accept(GuardState(), Dir.HOST, k.keyH2P, String(readyFrame), now)
        val got = assertIs<GuardResult.Received>(r)
        assertEquals(lanV.getValue("ready"), got.message)
        assertIs<HostMessage.LanReady>(RelayJson.decodeHost(got.message))
    }

    @Test
    fun `the client handshakes with a host over loopback and both directions flow`() {
        val server = ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))
        val fromPhone = LinkedBlockingQueue<JsonElement>()
        val hostThread = thread(isDaemon = true) {
            server.accept().use { s ->
                val input = s.getInputStream()
                val out = s.getOutputStream()
                val hostNonce = ByteArray(16) { 7 }
                out.write(LanWire.frame(LanWire.HOST_MAGIC + hostNonce)); out.flush()
                val reader = FrameReader()
                val buf = ByteArray(8192)
                val queue = ArrayDeque<ByteArray>()
                fun next(): ByteArray {
                    while (queue.isEmpty()) { val n = input.read(buf); check(n > 0); queue.addAll(reader.push(buf, n).filter { it.isNotEmpty() }) }
                    return queue.removeFirst()
                }
                val first = next()
                assertContentEquals(LanWire.PHONE_MAGIC, first.copyOfRange(0, 4))
                val k = LanWire.lanKeys(sk, hostNonce, first.copyOfRange(4, 20))
                var g = GuardState()
                val (g1, auth) = ReplayGuard.accept(g, Dir.PHONE, k.keyP2H, String(first.copyOfRange(20, first.size)), System.currentTimeMillis())
                g = g1
                assertIs<PhoneMessage.LanAuth>(RelayJson.decodePhone(assertIs<GuardResult.Received>(auth).message))
                val ready = RelayJson.encodeHost(HostMessage.LanReady("leonis", System.currentTimeMillis()))
                val cmd = RelayJson.encodeHost(HostMessage.DeviceCommand("d1", "battery"))
                // Both in one write: the client must not lose the second frame.
                out.write(LanWire.frame(LanWire.seal(ready, Dir.HOST, 1, System.currentTimeMillis(), k.keyH2P).toByteArray()) +
                    LanWire.frame(LanWire.seal(cmd, Dir.HOST, 2, System.currentTimeMillis(), k.keyH2P).toByteArray()))
                out.flush()
                val (_, r) = ReplayGuard.accept(g, Dir.PHONE, k.keyP2H, String(next()), System.currentTimeMillis())
                fromPhone.put(assertIs<GuardResult.Received>(r).message)
            }
        }
        val got = LinkedBlockingQueue<JsonElement>()
        val upLatch = CountDownLatch(1)
        val client = LanClient(session = { sk }, device = "Galaxy A05", onMessage = { got.put(it) }, onState = { if (it) upLatch.countDown() })
        try {
            client.offer(listOf("127.0.0.1"), server.localPort, 1)
            assertTrue(upLatch.await(5, TimeUnit.SECONDS), "connected")
            assertTrue(client.connected)
            val m = assertNotNull(got.poll(5, TimeUnit.SECONDS))
            val cmd = assertIs<HostMessage.DeviceCommand>(RelayJson.decodeHost(m))
            assertEquals("battery", cmd.cmd)
            assertTrue(client.send(RelayJson.encode(PhoneMessage.DeviceResult("d1", false, error = "unsupported: battery"))))
            val back = assertNotNull(fromPhone.poll(5, TimeUnit.SECONDS))
            assertEquals("unsupported: battery", back.jsonObject.getValue("error").jsonPrimitive.content)
            hostThread.join(5_000)
        } finally {
            client.close()
            server.close()
        }
        assertFalse(client.connected)
    }

    // ── the reducer and the engine ─────────────────────────────────────────────────────────

    private fun paired(): State = State(phase = Phase.PAIRED, session = sk, outSeq = 5)

    @Test
    fun `lan_hello over ntfy becomes an offer, and LAN messages reach the chat`() {
        val s = paired()
        val body = Chunker.sealPayload(Chunker.pack(RelayJson.encodeHost(HostMessage.LanHello(listOf("192.168.1.20"), 47800, 9))), Dir.HOST, 1, now, sk.keyH2P).single()
        val st = RemoteSession.reduce(s, Event.Body(body, "n1", now))
        assertEquals(Effect.LanHello(listOf("192.168.1.20"), 47800, 9), st.effects.filterIsInstance<Effect.LanHello>().single())
        val alerts = HostMessage.Alerts(listOf(RelayAlert("a1", AlertLevel.WARN, "disk", "full", "2026-10-07T00:00:00Z")))
        val viaLan = RemoteSession.reduce(st.state, Event.LanMessage(RelayJson.json.parseToJsonElement(RelayJson.encodeHost(alerts)), now))
        assertEquals(listOf("a1"), viaLan.state.alerts.map { it.id })
    }

    @Test
    fun `with the LAN up sends cost no budget and are not chunk-limited`() {
        val up = RemoteSession.reduce(paired(), Event.LanState(true)).state
        assertTrue(up.lanUp)
        val st = RemoteSession.reduce(up, Event.Send("q1", "x".repeat(8000), now))
        assertEquals(1, st.effects.filterIsInstance<Effect.Publish>().size)
        assertEquals(up.budget, st.state.budget)
        val down = RemoteSession.reduce(paired(), Event.Send("q2", "hi", now))
        assertTrue(down.state.budget != paired().budget, "ntfy sends are counted")
        assertFalse(RemoteSession.reduce(State(), Event.LanState(true)).state.lanUp, "never up while unpaired")
    }

    @Test
    fun `a device command from the LAN is answered on the LAN only`() {
        val up = RemoteSession.reduce(paired(), Event.LanState(true)).state
        val cmd = RelayJson.json.parseToJsonElement(RelayJson.encodeHost(HostMessage.DeviceCommand("d1", "battery", JsonObject(mapOf("x" to JsonPrimitive(1))))))
        val run = RemoteSession.reduce(up, Event.LanMessage(cmd, now)).effects.filterIsInstance<Effect.RunDevice>().single()
        assertTrue(run.viaLan)
        val done = RemoteSession.reduce(up, Event.DeviceDone("d1", UnsupportedDeviceHandler.handle("battery", run.args), true, now))
        val p = done.effects.filterIsInstance<Effect.Publish>().single()
        val r = assertIs<PhoneMessage.DeviceResult>(RelayJson.decodePhone(RelayJson.json.parseToJsonElement(p.json)))
        assertFalse(r.ok)
        assertEquals("unsupported: battery", r.error)
        // The LAN dropped before the answer: it is not sent over ntfy.
        val down = RemoteSession.reduce(up, Event.LanState(false)).state
        assertTrue(RemoteSession.reduce(down, Event.DeviceDone("d1", DeviceOutcome(true), true, now)).effects.none { it is Effect.Publish })
        // One the desktop sent over ntfy may be answered over ntfy.
        assertTrue(RemoteSession.reduce(down, Event.DeviceDone("d2", DeviceOutcome(true), false, now)).effects.any { it is Effect.Publish })
    }

    private class FakeLan : LanConnector {
        override var connected = false
        val sent = ArrayList<String>()
        val offers = ArrayList<Long>()
        override fun offer(addrs: List<String>, port: Int, epoch: Long) { offers.add(epoch) }
        override fun send(json: String): Boolean { if (connected) sent.add(json); return connected }
        override fun close() {}
    }

    @Test
    fun `the engine publishes over the LAN when up, falls back to ntfy when the socket is gone, and runs device commands`() {
        val ntfy = FakeTransport()
        val lan = FakeLan()
        val loop = Loop()
        val engine = RemoteEngine(paired(), ntfy, RecordingHost(), post = loop.post, lan = lan)
        lan.connected = true
        engine.dispatch(Event.LanState(true))
        engine.dispatch(Event.Send("q1", "hello", now))
        assertEquals(1, lan.sent.size)
        assertTrue(ntfy.bodies(sk.topicP2H).isEmpty())
        // The socket died before LanState(false) arrived: the publish falls back to ntfy.
        lan.connected = false
        engine.dispatch(Event.Send("q2", "again", now))
        assertEquals(1, ntfy.bodies(sk.topicP2H).size)
        engine.dispatch(Event.LanState(false))
        // A device command over the LAN is run by the (default) handler and answered on the LAN.
        lan.connected = true
        engine.dispatch(Event.LanState(true))
        engine.dispatch(Event.LanMessage(RelayJson.json.parseToJsonElement(RelayJson.encodeHost(HostMessage.DeviceCommand("d1", "screenshot"))), now))
        val r = assertIs<PhoneMessage.DeviceResult>(RelayJson.decodePhone(RelayJson.json.parseToJsonElement(lan.sent.last())))
        assertEquals("d1", r.id)
        assertFalse(r.ok)
        // lan_hello is handed to the connector.
        engine.dispatch(Event.Body(Chunker.sealPayload(Chunker.pack(RelayJson.encodeHost(HostMessage.LanHello(listOf("10.0.0.2"), 47800, 3))), Dir.HOST, 1, now, sk.keyH2P).single(), "n1", now))
        assertEquals(listOf(3L), lan.offers)
    }
}
