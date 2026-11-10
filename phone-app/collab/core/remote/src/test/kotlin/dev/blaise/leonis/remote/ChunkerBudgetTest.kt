package dev.blaise.leonis.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ChunkerTest {
    private val key = ByteArray(32) { 1 }

    @Test
    fun `small json that does not shrink is stored, text that shrinks is deflated`() {
        assertFalse(Chunker.pack("""{"type":"sync"}""").deflated)
        assertTrue(Chunker.pack("""{"type":"request","text":"${"a".repeat(500)}"}""").deflated)
    }

    @Test
    fun `a 40 KB answer fits 16 chunks of at most 4096 chars, more is refused`() {
        val json = RelayJson.encodeHost(HostMessage.Done("q", ReplayGuardTest.noisy(40_000), "c", Mode.ASK, null, emptyList()))
        val bodies = Chunker.sealPayload(Chunker.pack(json), Dir.HOST, 1, 0, key)
        assertTrue(bodies.size in 2..16)
        assertTrue(bodies.all { it.length <= 3878 })
        val tooBig = RelayJson.encodeHost(HostMessage.Done("q", ReplayGuardTest.noisy(70_000), "c", Mode.ASK, null, emptyList()))
        assertFailsWith<TooLarge> { Chunker.sealPayload(Chunker.pack(tooBig), Dir.HOST, 1, 0, key) }
    }

    @Test
    fun `inflate refuses truncated streams`() {
        val z = Chunker.deflateRaw(ReplayGuardTest.noisy(5000).toByteArray())
        assertFailsWith<java.util.zip.DataFormatException> { Chunker.inflateRaw(z.copyOfRange(0, z.size / 2)) }
    }
}

class BudgetTest {
    private val day = 1_790_000_000_000L - 1_790_000_000_000L % 86_400_000L   // a UTC midnight

    @Test
    fun `local count per UTC day with a daily limit of 70`() {
        var b = BudgetState()
        assertEquals(70, Budget.remaining(b, day + 1000))
        b = Budget.record(b, 16, day + 1000)
        b = Budget.record(b, 4, day + 2000)
        assertEquals(50, Budget.remaining(b, day + 3000))
        assertEquals(70, Budget.remaining(b, day + 86_400_000L))          // a new UTC day
        b = Budget.record(b, 1, day + 86_400_000L)
        assertEquals(69, Budget.remaining(b, day + 86_400_001L))
    }

    @Test
    fun `admission keeps reserves so a confirm_response still gets out`() {
        var b = BudgetState()
        b = Budget.record(b, 66, day)                                      // 4 left
        assertFalse(Budget.admit(b, Priority.BACKGROUND, 1, day))
        assertTrue(Budget.admit(b, Priority.REQUEST, 2, day))
        assertFalse(Budget.admit(b, Priority.REQUEST, 3, day))
        assertTrue(Budget.admit(b, Priority.ESSENTIAL, 4, day))
        b = Budget.record(b, 4, day)
        assertFalse(Budget.admit(b, Priority.ESSENTIAL, 1, day))
    }

    @Test
    fun `the server's messages_remaining is the truth, the local count fills the gaps`() {
        assertEquals(12, Budget.parseAccount("""{"limits":{"messages":250},"stats":{"messages":238,"messages_remaining":12}}"""))
        assertNull(Budget.parseAccount("not json"))
        var b = Budget.withServer(BudgetState(), 12, day + 10)
        assertEquals(12, Budget.remaining(b, day + 20))
        b = Budget.record(b, 2, day + 30)
        assertEquals(10, Budget.remaining(b, day + 40))
        assertTrue(Budget.needsServerCheck(b, day + 10 + Budget.SERVER_CHECK_MS))
        assertFalse(Budget.needsServerCheck(b, day + 20))
        b = Budget.withServer(b, 0, day + 50)
        assertEquals(0, Budget.remaining(b, day + 60))
        assertEquals(70, Budget.remaining(b, day + 86_400_000L))           // yesterday's server value no longer applies
    }
}
