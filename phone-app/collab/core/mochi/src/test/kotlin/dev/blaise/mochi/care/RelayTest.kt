package dev.blaise.mochi.care

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertIs
import kotlin.test.assertTrue

class RelayTest {
    private val prompt = "What is the capital of Rwanda?"
    private fun screen(vararg texts: String) = texts.joinToString("\n") { "TextView \"$it\" (0.50,0.50)" } + "\n[1] EditText \"Ask Gemini\" (0.50,0.95) editable"

    @Test fun waitsWhileThereIsNoReply() {
        val r = RelayReader(prompt)
        assertIs<RelayState.Waiting>(r.feed(0, screen(prompt)))
        assertIs<RelayState.Waiting>(r.feed(500, screen(prompt, "Gemini")))
    }

    @Test fun picksTheLastLongTextOnceStable() {
        val r = RelayReader(prompt)
        val s = screen(prompt, "Kigali is the capital of Rwanda and its largest city.")
        assertIs<RelayState.Waiting>(r.feed(0, s))
        assertIs<RelayState.Waiting>(r.feed(1000, s))
        val done = r.feed(1600, s)
        assertIs<RelayState.Done>(done)
        assertEquals("Kigali is the capital of Rwanda and its largest city.", done.reply)
    }

    @Test fun aStreamingReplyResetsTheTimer() {
        val r = RelayReader(prompt)
        r.feed(0, screen(prompt, "Kigali is the capital of"))
        r.feed(1000, screen(prompt, "Kigali is the capital of Rwanda"))
        assertIs<RelayState.Waiting>(r.feed(2000, screen(prompt, "Kigali is the capital of Rwanda and its largest city.")))
        assertIs<RelayState.Done>(r.feed(3600, screen(prompt, "Kigali is the capital of Rwanda and its largest city.")))
    }

    @Test fun anOldAnswerOnScreenIsNeverTheReply() {
        val r = RelayReader(prompt)
        val old = "Earlier: the tallest mountain in Rwanda is Karisimbi."
        r.baseline(listOf(old))
        assertIs<RelayState.Waiting>(r.feed(0, screen(old, prompt)))
        assertIs<RelayState.Waiting>(r.feed(2000, screen(old, prompt)))
        r.feed(2500, screen(old, prompt, "Kigali is the capital of Rwanda and its largest city."))
        val done = r.feed(4100, screen(old, prompt, "Kigali is the capital of Rwanda and its largest city."))
        assertIs<RelayState.Done>(done); assertEquals("Kigali is the capital of Rwanda and its largest city.", done.reply)
    }

    @Test fun onlyTextAfterTheQuestionCounts() {
        val r = RelayReader(prompt)
        val above = "A long line from an older exchange further up the chat."
        assertIs<RelayState.Waiting>(r.feed(0, screen(above, prompt)))
        assertIs<RelayState.Waiting>(r.feed(2000, screen(above, prompt)))
    }

    @Test fun timesOut() {
        val r = RelayReader(prompt)
        r.feed(0, screen(prompt))
        assertIs<RelayState.TimedOut>(r.feed(25_001, screen(prompt)))
    }

    @Test fun knowsGeminiPackages() {
        assertTrue(RelayTargets.isGemini("com.google.android.googlequicksearchbox"))
        assertTrue(RelayTargets.isGemini("com.google.android.apps.bard"))
        assertTrue(!RelayTargets.isGemini("com.whatsapp"))
    }
}
