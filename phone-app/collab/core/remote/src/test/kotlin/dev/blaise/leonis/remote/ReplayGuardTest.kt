package dev.blaise.leonis.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

/** The phone's guard reads host bodies (peer H) under the inbound key of its state. */
class ReplayGuardTest {
    private val now = 1_790_000_000_000L
    private val pk = Fixture.pairingKeys
    private val sk = Fixture.sessionKeys
    private val msg = HostMessage.Working("q1", 2)

    private fun body(seq: Long, key: ByteArray = sk.keyH2P, dir: Char = Dir.HOST, ts: Long = now): String =
        Chunker.sealPayload(Chunker.pack(RelayJson.encodeHost(msg)), dir, seq, ts, key).single()

    private fun accept(g: GuardState, b: String, at: Long = now, key: ByteArray? = sk.keyH2P) = ReplayGuard.accept(g, Dir.HOST, key, b, at)

    @Test
    fun `a good body is received and its seq becomes the last completed`() {
        val (g, r) = accept(GuardState(), body(5))
        assertIs<GuardResult.Received>(r)
        assertEquals(5, g.lastCompletedSeq)
        assertEquals(msg, RelayJson.decodeHost(r.message))
    }

    @Test
    fun `the same seq, then a lower seq, are old`() {
        val (g, _) = accept(GuardState(), body(5))
        assertEquals(GuardResult.Rejected(Reject.OLD_SEQ), accept(g, body(5)).second)
        assertEquals(GuardResult.Rejected(Reject.OLD_SEQ), accept(g, body(4)).second)
        assertIs<GuardResult.Received>(accept(g, body(6)).second)
    }

    @Test
    fun `a tampered header fails to decrypt`() {
        val raw = RelayCrypto.unb64url(body(5).removePrefix("L1"))
        raw[10] = (raw[10].toInt() xor 1).toByte()     // a seq byte: the header is the AAD
        assertEquals(GuardResult.Rejected(Reject.DECRYPT), accept(GuardState(), "L1" + RelayCrypto.b64url(raw)).second)
    }

    @Test
    fun `the wrong direction is dropped`() {
        assertEquals(GuardResult.Rejected(Reject.DIRECTION), accept(GuardState(), body(5, dir = Dir.PHONE)).second)
    }

    @Test
    fun `the wrong key, noise and no key are decrypt failures, counted`() {
        var g = GuardState()
        for (b in listOf(body(5, key = sk.keyP2H), "hello", "L1!!!", "L1AAAA")) {
            val (ng, r) = accept(g, b)
            assertEquals(GuardResult.Rejected(Reject.DECRYPT), r)
            g = ng
        }
        assertEquals(GuardResult.Rejected(Reject.DECRYPT), accept(g, body(5), key = null).second)
        assertEquals(4, g.rejected[Reject.DECRYPT])
    }

    @Test
    fun `a pairing-key message after accept is rejected`() {
        // Once paired the inbound key is the session key; a welcome replayed under the pairing key fails.
        val replay = Chunker.sealPayload(
            Chunker.pack(RelayJson.encodeHost(HostMessage.Welcome("leonis", true, "x", now))), Dir.HOST, 9, now, pk.keyH2P,
        ).single()
        assertEquals(GuardResult.Rejected(Reject.DECRYPT), accept(GuardState(), replay).second)
    }

    @Test
    fun `a ts more than 13 h away is dropped, 12 h is fine`() {
        val h = 3_600_000L
        assertEquals(GuardResult.Rejected(Reject.CLOCK), accept(GuardState(), body(5, ts = now - 13 * h - 1)).second)
        assertEquals(GuardResult.Rejected(Reject.CLOCK), accept(GuardState(), body(5, ts = now + 13 * h + 1)).second)
        assertIs<GuardResult.Received>(accept(GuardState(), body(5, ts = now - 12 * h)).second)
    }

    @Test
    fun `chunks reassemble out of order, a duplicate chunk is dropped, and incomplete ones expire`() {
        val big = HostMessage.Done("q1", noisy(9000), "c1", Mode.ASK, null, listOf("m"))
        val bodies = Chunker.sealPayload(Chunker.pack(RelayJson.encodeHost(big)), Dir.HOST, 7, now, sk.keyH2P)
        assertEquals(3, bodies.size)

        var (g, r) = accept(GuardState(), bodies[2])
        assertEquals(GuardResult.Pending, r)
        assertEquals(GuardResult.Rejected(Reject.DUPLICATE), accept(g, bodies[2]).second)
        accept(g, bodies[0]).let { g = it.first; assertEquals(GuardResult.Pending, it.second) }
        val done = accept(g, bodies[1])
        assertEquals(big, RelayJson.decodeHost(assertIs<GuardResult.Received>(done.second).message))
        assertTrue(done.first.partial.isEmpty())

        // Two chunks, then 2 min pass: the partial is gone and the last chunk alone stays pending.
        var g2 = accept(GuardState(), bodies[0]).first
        g2 = accept(g2, bodies[1]).first
        val later = now + ReplayGuard.REASSEMBLY_MS + 1
        val (g3, r3) = accept(g2, bodies[2], at = later)
        assertEquals(GuardResult.Pending, r3)
        assertEquals(1, g3.partial.getValue(7).pieces.size)
    }

    companion object {
        /** Text that deflates poorly. */
        fun noisy(chars: Int): String {
            val out = StringBuilder()
            var h = "leonis".toByteArray()
            val md = java.security.MessageDigest.getInstance("SHA-256")
            while (out.length < chars) {
                h = md.digest(h)
                out.append(java.util.Base64.getEncoder().encodeToString(h))
            }
            return out.substring(0, chars)
        }
    }
}
