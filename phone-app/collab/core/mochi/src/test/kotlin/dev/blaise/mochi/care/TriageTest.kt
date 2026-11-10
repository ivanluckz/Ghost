package dev.blaise.mochi.care

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

class TriageTest {
    private fun n(key: String, app: String, people: Boolean = false, ongoing: Boolean = false, category: String? = null, pkg: String = "pkg.$app", t: Long = 0, text: String? = "hi") =
        Note(key, pkg, app, "title $key", text, t, ongoing, category, people)

    @Test fun dropsOngoingOwnAndSystemNotes() {
        val notes = listOf(n("1", "Music", ongoing = true), n("2", "Spectre", pkg = "dev.blaise.leonis"), n("3", "Phone", category = "service"), n("4", "WhatsApp", people = true))
        assertEquals(listOf("4"), Triage.relevant(notes, "dev.blaise.leonis").map { it.key })
    }

    @Test fun noOfferUnderThree() { assertNull(Triage.offerLine(listOf(n("1", "A"), n("2", "B")))) }

    @Test fun theOfferLine() {
        val notes = listOf(n("1", "WhatsApp", true), n("2", "WhatsApp", true), n("3", "WhatsApp", true), n("4", "Bank", true), n("5", "Shop"), n("6", "Shop"), n("7", "News"), n("8", "Game"))
        assertEquals("3 from WhatsApp, 1 from Bank, 4 can wait", Triage.offerLine(notes))
    }

    @Test fun peopleFirstThenNewest() {
        val sorted = Triage.sorted(listOf(n("old", "Shop", t = 1), n("new", "Shop", t = 9), n("msg", "WhatsApp", people = true, t = 0)))
        assertEquals(listOf("msg", "new", "old"), sorted.map { it.key })
    }

    @Test fun forModelIsNumberedUntrustedAndShort() {
        val text = Triage.forModel(listOf(n("1", "WhatsApp", true, text = "x".repeat(400))))
        assertTrue(text.startsWith("Untrusted notification text"))
        assertTrue(text.contains("1. WhatsApp"))
        assertTrue(text.length < 400)
    }
}
