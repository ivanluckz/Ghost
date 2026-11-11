package dev.blaise.ghost.brain

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

/** The read-then-tap flow Ghost uses to drive the screen, with the Risk check wrapped around the runner the way the sheet does it. */
class ScreenFlowTest {
    private val tree = "App: com.example.notes\n[1] Button \"New note\" (0.50,0.90) clickable\n[2] Button \"Send\" (0.90,0.10) clickable"

    private class Recorder(val tree: String) : ToolRunner {
        val ran = mutableListOf<ToolCall>()
        override fun run(call: ToolCall): ToolResult { ran += call; return when (call.name) { "read_screen" -> ToolResult(call.id, call.name, tree); else -> ToolResult(call.id, call.name, "ok") } }
    }

    private class Approvals(val answer: Boolean) : AgentUi {
        var asked = 0
        override fun step(label: String) {}
        override fun stepDone(ok: Boolean, note: String?) {}
        override fun approve(action: String, details: String): Boolean { asked++; return answer }
        override fun ask(question: String): String? = null
        override fun say(text: String) {}
    }

    /** The sheet's wrapper: Risk decides whether to ask first; a decline is reported, not run. */
    private fun guarded(inner: ToolRunner, ui: AgentUi, foreground: String?) = object : ToolRunner {
        override fun run(call: ToolCall): ToolResult =
            if (Risk.needsApproval(call.name, call.args, foreground) && !ui.approve(Jobs.describe(call), "")) ToolResult(call.id, call.name, GhostAgent.DECLINED) else inner.run(call)
    }

    @Test fun readThenTapByNumber() {
        val p = AgentTest.Fake(
            Turn("", listOf(ToolCall("c0", "read_screen", JsonObject(emptyMap())))),
            Turn("", listOf(ToolCall("c1", "tap", buildJsonObject { put("number", 1) }))),
            Turn("Made a new note.", emptyList()),
        )
        val r = Recorder(tree)
        val out = GhostAgent(p, Jobs.ALL, guarded(r, Approvals(true), "com.example.notes"), Approvals(true), "sys", describe = Jobs::describe).run("new note")
        assertEquals("Made a new note.", out)
        assertEquals(listOf("read_screen", "tap"), r.ran.map { it.name })
        assertTrue((p.sent[1] as List<*>).filterIsInstance<ToolResult>()[0].text.contains("[1] Button \"New note\""))
    }

    @Test fun riskyTapAsksAndADeclineStopsIt() {
        val p = AgentTest.Fake(Turn("", listOf(ToolCall("c0", "tap", buildJsonObject { put("text", "Send") }))), Turn("Not sent.", emptyList()))
        val r = Recorder(tree)
        val ui = Approvals(false)
        val out = GhostAgent(p, Jobs.ALL, guarded(r, ui, "com.example.notes"), ui, "sys", describe = Jobs::describe).run("send it")
        assertEquals("Not sent.", out)
        assertEquals(1, ui.asked)
        assertTrue(r.ran.isEmpty())
        assertTrue((p.sent[1] as List<*>).filterIsInstance<ToolResult>()[0].text.contains("declined"))
    }

    @Test fun bankingAppTapAsksEvenForPlainText() {
        val p = AgentTest.Fake(Turn("", listOf(ToolCall("c0", "tap", buildJsonObject { put("number", 1) }))), Turn("Done.", emptyList()))
        val ui = Approvals(true)
        GhostAgent(p, Jobs.ALL, guarded(Recorder(tree), ui, "rw.bk.mobile.bank"), ui, "sys", describe = Jobs::describe).run("tap it")
        assertEquals(1, ui.asked)
    }
}
