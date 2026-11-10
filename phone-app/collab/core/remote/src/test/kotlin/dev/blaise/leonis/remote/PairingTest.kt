package dev.blaise.leonis.remote

import kotlin.test.Test
import kotlin.test.assertContentEquals
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertTrue

class PairingTest {
    private val key = ByteArray(32) { (it * 7 + 3).toByte() }
    private val compact = Pairing.encodeCode(key)

    @Test
    fun `format is 56 chars in 14 groups of 4 after the LNS1 label`() {
        assertEquals(56, compact.length)
        val shown = Pairing.displayCode(compact)
        assertTrue(shown.startsWith("LNS1 · "))
        assertEquals(14, shown.removePrefix("LNS1 · ").split('-').size)
    }

    @Test
    fun `parses with and without the LNS1 prefix, in any case, with O and I-L mixups`() {
        val inputs = listOf(
            compact, "LNS1$compact", "lns1 $compact", "LNS1-$compact", Pairing.displayCode(compact),
            "  ${compact.lowercase()}  ", compact.chunked(4).joinToString(" "),
            compact.replace('0', 'O').replace('1', 'I'), "lns1-" + compact.replace('1', 'l'),
        )
        for (i in inputs) {
            val r = Pairing.parseCode(i)
            assertIs<Pairing.CodeResult.Ok>(r, i)
            assertContentEquals(key, r.codeKey)
        }
    }

    @Test
    fun `a typo fails the checksum before any network use`() {
        val i = 20
        val typo = compact.substring(0, i) + (if (compact[i] == 'A') 'B' else 'A') + compact.substring(i + 1)
        val r = Pairing.parseCode(typo)
        assertIs<Pairing.CodeResult.Bad>(r)
        assertTrue("checksum" in r.error)
    }

    @Test
    fun `wrong length and bad characters are refused`() {
        assertTrue("56 characters" in (Pairing.parseCode(compact.dropLast(1)) as Pairing.CodeResult.Bad).error)
        assertIs<Pairing.CodeResult.Bad>(Pairing.parseCode(compact.dropLast(1) + "U"))
        assertIs<Pairing.CodeResult.Bad>(Pairing.parseCode(""))
    }

    @Test
    fun `normalize strips the prefix for Paste`() {
        assertEquals(compact, Pairing.normalize(Pairing.displayCode(compact)))
        assertEquals(compact, Pairing.normalize("lns1-${compact.lowercase()}"))
    }

    @Test
    fun `the uri round-trips its server and refuses non-https`() {
        val server = "https://relay.example.org/ntfy"
        val uri = Pairing.pairingUri(compact, server)
        assertTrue(uri.startsWith("leonis://pair?c=$compact&s=https%3A%2F%2F"))
        val r = Pairing.parsePairingUri(uri)
        assertIs<Pairing.UriResult.Ok>(r)
        assertEquals(server, r.server)
        assertEquals(compact, r.compact)
        assertContentEquals(key, r.codeKey)

        assertFailsWith<IllegalArgumentException> { Pairing.pairingUri(compact, "http://ntfy.sh") }
        assertIs<Pairing.UriResult.Bad>(Pairing.parsePairingUri("leonis://pair?c=$compact&s=http%3A%2F%2Fntfy.sh"))
        assertIs<Pairing.UriResult.Bad>(Pairing.parsePairingUri("leonis://pair?c=$compact"))
        assertIs<Pairing.UriResult.Bad>(Pairing.parsePairingUri("https://pair?c=$compact&s=https%3A%2F%2Fntfy.sh"))
        assertIs<Pairing.UriResult.Bad>(Pairing.parsePairingUri("leonis://other?c=$compact&s=https%3A%2F%2Fntfy.sh"))
    }

    @Test
    fun `https only for the advanced server field`() {
        assertTrue(Pairing.isHttpsServer("https://ntfy.sh"))
        assertFalse(Pairing.isHttpsServer("http://ntfy.sh"))
        assertFalse(Pairing.isHttpsServer("https://"))
        assertFalse(Pairing.isHttpsServer("ntfy.sh"))
    }

    @Test
    fun `base32 and hex round-trip`() {
        val b = ByteArray(35) { it.toByte() }
        assertContentEquals(b, Base32.decode(Base32.encode(b)))
        assertContentEquals(b, Hex.decode(Hex.encode(b)))
    }

    @Test
    fun `keys never print`() {
        val k = RelayCrypto.pairingKeys(key)
        val s = k.toString()
        assertFalse(k.topicH2P in s)
        assertTrue(k.topicH2P.take(4) in s)
        assertContentEquals(k.keyH2P, DirectionKeys.fromBytes(k.toBytes())!!.keyH2P)
        assertEquals(k, DirectionKeys.fromBytes(k.toBytes()))
    }
}
