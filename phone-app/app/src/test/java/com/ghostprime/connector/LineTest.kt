package com.ghostprime.connector

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

/** The locked line to the laptop: nobody else on the Wi-Fi can read it, and nobody else can answer. */
@RunWith(RobolectricTestRunner::class)
class LineTest {
    @get:Rule val phone = Phone()

    private fun bytes(hex: String) = hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray()
    private fun hex(bytes: ByteArray) = bytes.joinToString("") { "%02x".format(it) }

    // The same samples as in pc-app's scripts/smoke-locked-line.mjs. If one of the two ends changes, its test says so.
    private val session = bytes("000102030405060708090a0b0c0d0e0f")
    private val nonce = bytes("101112131415161718191a1b")
    private val asked = """{"method":"POST","path":"/task","body":{"prompt":"Fungura YouTube · ouvre le été"}}"""
    private val request = "101112131415161718191a1bc8e9b641d7dcfd2b6c010069b89ffbfd657d84b02203509f7fe01a527fb7cd9108341d2ce7111345fe2c1d9795561b17a7f3d5299c208747139f8abed7eb2116ac82f34046b6812b560e898ee07522b3fbfdd568d10eb0279386b543884db5ee3c8c6d78cc43"
    private val answer = "202122232425262728292a2b1f55ee193b1bed6d3ee5acd92d973d0d5dde1b5f5bb03b66fdca408233df9a189f11e521642b463e56fe34fe33cd62c0a74991f089"

    @Test fun itSpeaksTheLaptopsLanguage() {
        assertEquals(request, hex(Line.lock(Line.key("sample token", Line.TO_LAPTOP), asked, session, nonce)))
        assertEquals("""{"status":200,"body":"{\"ok\":true}"}""", Line.unlock(Line.key("sample token", Line.TO_PHONE), bytes(answer), nonce))
    }

    @Test fun nothingOnTheWifiCanBeRead() = FakeLaptop(listOf("user" to "my secret plan"), listOf("Send it?" to "")).use { laptop ->
        phone.pair(laptop)
        assertEquals("my secret plan", LaptopApi.chat(phone.app, -1).messages.single().content)
        LaptopApi.answer(phone.app, LaptopApi.confirms(phone.app).single().id, true)
        val wire = String(laptop.wire.toByteArray(), Charsets.ISO_8859_1)
        assertEquals("it asked again only for the session", 4, Regex("POST /line").findAll(wire).count())
        listOf("test", "token", "chat", "confirm", "accepted").forEach { assertFalse("\"$it\" can be read", it in wire) }
    }

    @Test fun aLaptopThatStartedAgainIsNoSurprise() = FakeLaptop(emptyList()).use { laptop ->
        phone.pair(laptop)
        LaptopApi.chat(phone.app, -1)
        laptop.session = Line.nonce() + ByteArray(4)
        assertEquals(1, LaptopApi.chat(phone.app, -1).seq)
    }

    @Test fun whatIsWrongIsSaidInPlainWords() = FakeLaptop(emptyList()).use { laptop ->
        phone.pair(laptop)
        fun problem(status: Int, body: ByteArray): String {
            laptop.instead = status to body
            return assertThrows(Exception::class.java) { LaptopApi.chat(phone.app, -1) }.message!!
        }
        assertEquals("wrong token: pair again on the Connection tab", problem(403, """{"line":1,"error":"another token"}""".toByteArray()))
        // Ghost-Prime from before the locked line: it knows no /line, and the token isn't in the address.
        assertEquals("the laptop app is too old for this (update Ghost-Prime)", problem(403, """{"error":"bad token"}""".toByteArray()))
        // Somebody else on the Wi-Fi: with nothing, with what isn't locked, with what the laptop once said to another question.
        val old = Line.lock(Line.key("test", Line.TO_PHONE), """{"status":200,"body":"{\"seq\":1}"}""", nonce)
        for (body in listOf(ByteArray(0), """{"seq":1,"messages":[]}""".toByteArray(), old))
            assertEquals("something else on this Wi-Fi answered, not your laptop", problem(200, body))
        // Another session every time: it doesn't ask for ever.
        assertTrue("let this phone in" in problem(409, ByteArray(16) { 7 }))
    }
}
