package dev.blaise.leonis.remote

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertNotNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** The host's committed vectors, reproduced byte for byte. */
class VectorsTest {
    private val f = Fixture

    @Test
    fun `crc16 check value`() {
        val check = f.obj("crc16").getValue("check").jsonObject
        assertEquals(check.getValue("crc").jsonPrimitive.content.toInt(), Pairing.crc16(f.str(check, "input").toByteArray()))
        assertEquals(0x29B1, Pairing.crc16("123456789".toByteArray()))
    }

    @Test
    fun `pairing code format, display, uri and every variant`() {
        val p = f.obj("pairing")
        val compact = Pairing.encodeCode(f.codeKey)
        assertEquals(f.str(p, "compact"), compact)
        assertEquals(f.str(p, "display"), Pairing.displayCode(compact))
        assertEquals(f.str(p, "uri"), Pairing.pairingUri(compact, "https://ntfy.sh"))
        for (v in p.getValue("variants").jsonArray) {
            val r = Pairing.parseCode(v.jsonPrimitive.content)
            assertIs<Pairing.CodeResult.Ok>(r, "variant ${v.jsonPrimitive.content}")
            assertContentEquals(f.codeKey, r.codeKey)
        }
        val u = Pairing.parsePairingUri(f.str(p, "uri"))
        assertIs<Pairing.UriResult.Ok>(u)
        assertContentEquals(f.codeKey, u.codeKey)
        assertEquals("https://ntfy.sh", u.server)
    }

    @Test
    fun `pairing keys and topics`() {
        assertEquals(f.pairingKeys, RelayCrypto.pairingKeys(f.codeKey))
        assertEquals(29, f.pairingKeys.topicH2P.length)
    }

    @Test
    fun `x25519 rfc 7748 keys, shared secret and session keys`() {
        val x = f.obj("x25519")
        val host = RelayCrypto.ephemeralFromPrivate(f.hex(x, "hostPriv"))
        val phone = RelayCrypto.ephemeralFromPrivate(f.hex(x, "phonePriv"))
        assertEquals(f.str(x, "hostPub"), Hex.encode(host.pub))
        assertEquals(f.str(x, "phonePub"), Hex.encode(phone.pub))
        assertEquals(f.str(x, "hostPubB64"), RelayCrypto.b64url(host.pub))
        assertEquals(f.str(x, "phonePubB64"), RelayCrypto.b64url(phone.pub))
        val a = RelayCrypto.sharedSecret(phone.privateKey, host.pub)
        val b = RelayCrypto.sharedSecret(host.privateKey, phone.pub)
        assertEquals(f.str(x, "shared"), Hex.encode(a))
        assertContentEquals(a, b)
        assertEquals(f.sessionKeys, RelayCrypto.sessionKeys(f.codeKey, a))
    }

    @Test
    fun `a generated key pair agrees with another`() {
        val a = RelayCrypto.generateEphemeral()
        val b = RelayCrypto.generateEphemeral()
        assertEquals(32, a.pub.size)
        assertContentEquals(RelayCrypto.sharedSecret(a.privateKey, b.pub), RelayCrypto.sharedSecret(b.privateKey, a.pub))
    }

    @Test
    fun `envelopes seal to the exact bodies and open to the message`() {
        val envelopes = f.root.getValue("envelopes").jsonArray
        assertEquals(7, envelopes.size)
        for (e in envelopes) {
            val o = e.jsonObject
            val name = f.str(o, "name")
            val key = f.key(f.str(o, "key"))
            val dir = f.str(o, "dir")[0]
            val seq = f.str(o, "seq").toLong()
            val ts = f.str(o, "ts").toLong()
            val deflated = o.getValue("deflated").jsonPrimitive.content.toBoolean()
            val payload = f.hex(o, "payload")
            val nonces = o.getValue("nonces").jsonArray.map { Hex.decode(it.jsonPrimitive.content) }
            val bodies = o.getValue("bodies").jsonArray.map { it.jsonPrimitive.content }
            val message: JsonElement = o.getValue("message")

            assertEquals(bodies, Chunker.sealPayload(Packed(deflated, payload), dir, seq, ts, key, nonces), name)
            assertTrue(bodies.all { it.length <= 4096 }, name)

            val pieces = java.io.ByteArrayOutputStream()
            bodies.forEachIndexed { i, b ->
                val opened = Envelope.open(b, key)
                assertEquals(Header(dir, deflated, seq, i, bodies.size, ts), opened.header, name)
                pieces.write(opened.piece)
            }
            assertContentEquals(payload, pieces.toByteArray(), name)
            val json = RelayJson.json.parseToJsonElement(Chunker.unpack(pieces.toByteArray(), deflated))
            assertEquals(message, json, name)

            // Our own pack round-trips (deflate bytes may differ from the host's zlib build).
            val again = Chunker.pack(json.toString())
            assertEquals(json, RelayJson.json.parseToJsonElement(Chunker.unpack(again.payload, again.deflated)), name)

            // The typed protocol reads and writes the same JSON.
            if (dir == Dir.PHONE) {
                val m = assertNotNull(RelayJson.decodePhone(message), name)
                assertEquals(message, RelayJson.json.parseToJsonElement(RelayJson.encode(m)), name)
            } else {
                val m = assertNotNull(RelayJson.decodeHost(message), name)
                assertEquals(message, RelayJson.json.parseToJsonElement(RelayJson.encodeHost(m)), name)
            }

            // And the receiving side's guard hands over exactly that message, in any chunk order.
            var g = GuardState()
            var got: GuardResult? = null
            for (b in bodies.reversed()) {
                val (ng, r) = ReplayGuard.accept(g, dir, key, b, ts)
                g = ng
                got = r
            }
            val received = assertIs<GuardResult.Received>(got, name)
            assertEquals(message, received.message, name)
            assertEquals(seq, g.lastCompletedSeq, name)
        }
    }

    @Test
    fun `negative vectors are dropped for the stated reason`() {
        val negatives = f.root.getValue("negative").jsonArray
        assertTrue(negatives.size >= 5)
        for (n in negatives) {
            val o = n.jsonObject
            val name = f.str(o, "name")
            // receiver 'host' reads what the phone sent (peer P); a 'phone' receiver would mirror it (peer H).
            val peer = if (f.str(o, "receiver") == "host") Dir.PHONE else Dir.HOST
            val state = GuardState(lastCompletedSeq = f.str(o, "lastCompletedSeq").toLong())
            val (_, r) = ReplayGuard.accept(state, peer, f.key(f.str(o, "key")), f.str(o, "body"), 1_790_000_000_000L)
            when (val expect = f.str(o, "expect")) {
                "accept" -> assertIs<GuardResult.Received>(r, name)
                else -> assertEquals(GuardResult.Rejected(Reject.valueOf(expect.uppercase())), r, name)
            }
        }
    }
}
