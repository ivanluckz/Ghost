package dev.blaise.ghost.brain

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlin.test.assertTrue

/** Review C1: the approval check must see what a tap will actually hit, not only what the model typed. */
class ScreenTextTest {
    private val tree = """
        [1] Button "Facebook" (0.20,0.30) clickable
        [2] Button "OK" (0.50,0.50) clickable
        [3] Button "Book now" (0.50,0.70) clickable
        TextView "Hello there" (0.50,0.10)
        [4] Button "Send" (0.90,0.95) clickable
    """.trimIndent()

    @Test fun labelForARef() { assertEquals("Send", ScreenText.labelForRef(tree, 4)); assertNull(ScreenText.labelForRef(tree, 9)) }

    @Test fun findPrefersExactThenPrefixThenContains() {
        assertEquals(2, ScreenText.find(tree, "OK")?.ref)      // not "Book now" or "Facebook"
        assertEquals(3, ScreenText.find(tree, "book")?.ref)    // starts-with beats contains (Facebook)
        assertEquals(1, ScreenText.find(tree, "aceb")?.ref)    // contains as the last resort
        assertEquals("Hello there", ScreenText.find(tree, "hello")?.label)
        assertNull(ScreenText.find(tree, "zzz"))
    }

    @Test fun labelAtAPoint() {
        assertEquals("Send", ScreenText.labelAt(tree, 0.9, 0.95))
        assertEquals("Send", ScreenText.labelAt(tree, 0.88, 0.93))
        assertNull(ScreenText.labelAt(tree, 0.1, 0.9))
    }

    @Test fun resolveUsesTheRightSource() {
        assertEquals("Send", ScreenText.resolve(ToolCall("c", "tap", buildJsonObject { put("number", 4) }), tree))
        assertEquals("OK", ScreenText.resolve(ToolCall("c", "tap", buildJsonObject { put("text", "OK") }), tree))
        assertEquals("Send", ScreenText.resolve(ToolCall("c", "tap", buildJsonObject { put("x", 0.9); put("y", 0.95) }), tree))
        assertNull(ScreenText.resolve(ToolCall("c", "swipe", JsonObject(emptyMap())), tree))
    }
}

class GuardTest {
    private val tree = "[1] Button \"New note\" (0.50,0.90) clickable\n[2] Button \"Send\" (0.90,0.10) clickable"
    private class Ui(val answer: Boolean) : AgentUi {
        val asked = mutableListOf<String>()
        override fun step(label: String) {}
        override fun stepDone(ok: Boolean, note: String?) {}
        override fun approve(action: String, details: String): Boolean { asked += action; return answer }
        override fun ask(question: String): String? = null
        override fun say(text: String) {}
    }
    private class Runner : ToolRunner { val ran = mutableListOf<String>(); override fun run(call: ToolCall): ToolResult { ran += call.name; return ToolResult(call.id, call.name, "ok") } }

    @Test fun tapByNumberOnSendAsksWithTheRealLabel() {
        val ui = Ui(false); val r = Runner()
        val g = ApprovalGuard(r, ui, foreground = { "com.example.notes" }, screenText = { tree })
        val res = g.run(ToolCall("c0", "tap", buildJsonObject { put("number", 2) }))
        assertEquals(listOf("Tap \"Send\""), ui.asked)
        assertTrue(r.ran.isEmpty()); assertTrue(res.text.contains("declined"))
    }

    @Test fun harmlessTapByNumberRunsWithoutAsking() {
        val ui = Ui(true); val r = Runner()
        ApprovalGuard(r, ui, foreground = { "com.example.notes" }, screenText = { tree }).run(ToolCall("c0", "tap", buildJsonObject { put("number", 1) }))
        assertTrue(ui.asked.isEmpty()); assertEquals(listOf("tap"), r.ran)
    }

    @Test fun unresolvableTapAsks() {
        val ui = Ui(true)
        ApprovalGuard(Runner(), ui, foreground = { "com.example.notes" }, screenText = { tree }).run(ToolCall("c0", "tap", buildJsonObject { put("x", 0.1); put("y", 0.5) }))
        assertEquals(1, ui.asked.size)
    }
}
