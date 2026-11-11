package dev.blaise.ghost.brain

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class AgentTest {
    class Fake(vararg val turns: Turn) : Provider {
        val sent = mutableListOf<Any>()
        var i = 0
        override fun user(text: String, imageBase64: String?) { sent += "user:$text" }
        override fun call(system: String, tools: List<ToolDef>): Turn = turns[minOf(i++, turns.size - 1)]
        override fun results(results: List<ToolResult>) { sent.add(results) }
    }
    class Runner(val f: (ToolCall) -> ToolResult) : ToolRunner {
        val ran = mutableListOf<String>()
        override fun run(call: ToolCall) = f(call).also { ran += call.name }
    }
    class Ui(var approveAnswer: Boolean = true) : AgentUi {
        val steps = mutableListOf<String>()
        val said = mutableListOf<String>()
        override fun step(label: String) { steps += label }
        override fun stepDone(ok: Boolean, note: String?) {}
        override fun approve(action: String, details: String) = approveAnswer
        override fun ask(question: String): String? = "blue"
        override fun say(text: String) { said += text }
    }
    private val tools = listOf(ToolDef("flashlight", "t"), ToolDef("request_approval", "a"), ToolDef("ask_user", "q"))
    private fun results(p: Fake, n: Int = 1) = (p.sent[n] as List<*>).filterIsInstance<ToolResult>()

    @Test fun plainAnswer() { val a = GhostAgent(Fake(Turn("Hi!", emptyList())), tools, Runner { ToolResult(it.id, it.name, "ok") }, Ui(), "sys"); assertEquals("Hi!", a.run("hello")) }

    @Test fun toolCallThenAnswer() {
        val p = Fake(Turn("", listOf(ToolCall("c0", "flashlight", buildJsonObject { put("on", true) }))), Turn("Done.", emptyList()))
        val r = Runner { ToolResult(it.id, it.name, "torch on") }
        assertEquals("Done.", GhostAgent(p, tools, r, Ui(), "sys").run("torch"))
        assertEquals(listOf("flashlight"), r.ran)
        assertEquals("torch on", results(p)[0].text)
    }

    @Test fun everyCallGetsAResultWhenStopped() {
        val p = Fake(Turn("", listOf(ToolCall("c0", "flashlight", JsonObject(emptyMap())), ToolCall("c1", "flashlight", JsonObject(emptyMap())))), Turn("x", emptyList()))
        val a = GhostAgent(p, tools, Runner { ToolResult(it.id, it.name, "ok") }, Ui(), "sys")
        a.stopped = true
        assertEquals("Stopped.", a.run("go"))
    }

    @Test fun stopAfterFirstCallAnswersTheSecond() {
        lateinit var a: GhostAgent
        val p = Fake(Turn("", listOf(ToolCall("c0", "flashlight", JsonObject(emptyMap())), ToolCall("c1", "flashlight", JsonObject(emptyMap())))), Turn("x", emptyList()))
        val r = Runner { a.stopped = true; ToolResult(it.id, it.name, "ok") }
        a = GhostAgent(p, tools, r, Ui(), "sys")
        a.run("go")
        val res = results(p)
        assertEquals(2, res.size)
        assertTrue(res[1].error)
        assertEquals(listOf("flashlight"), r.ran)
    }

    @Test fun declinedApprovalIsReportedNotRun() {
        val p = Fake(Turn("", listOf(ToolCall("c0", "request_approval", buildJsonObject { put("action", "Send the message") }))), Turn("Okay, not sending.", emptyList()))
        val r = Runner { ToolResult(it.id, it.name, "ok") }
        assertEquals("Okay, not sending.", GhostAgent(p, tools, r, Ui(approveAnswer = false), "sys").run("send"))
        assertTrue(r.ran.isEmpty())
        assertTrue(results(p)[0].text.contains("declined"))
    }

    @Test fun askUserReturnsTheAnswer() {
        val p = Fake(Turn("", listOf(ToolCall("c0", "ask_user", buildJsonObject { put("question", "Which colour?") }))), Turn("Blue it is.", emptyList()))
        GhostAgent(p, tools, Runner { ToolResult(it.id, it.name, "ok") }, Ui(), "sys").run("pick")
        assertTrue(results(p)[0].text.contains("blue"))
    }

    @Test fun maxStepsEnds() {
        val p = Fake(Turn("", listOf(ToolCall("c0", "flashlight", JsonObject(emptyMap())))))
        val out = GhostAgent(p, tools, Runner { ToolResult(it.id, it.name, "ok") }, Ui(), "sys", maxSteps = 3).run("loop")
        assertTrue(out.startsWith("I stopped after 3 steps"))
    }

    @Test fun stopDuringTheModelCallRunsNoToolsButAnswersThem() {
        lateinit var a: GhostAgent
        val p = object : Provider {
            val sent = mutableListOf<List<ToolResult>>()
            override fun user(text: String, imageBase64: String?) {}
            override fun call(system: String, tools: List<ToolDef>): Turn { a.stopped = true; return Turn("", listOf(ToolCall("c0", "flashlight", JsonObject(emptyMap())))) }
            override fun results(results: List<ToolResult>) { sent += results }
        }
        val r = Runner { ToolResult(it.id, it.name, "ok") }
        a = GhostAgent(p, tools, r, Ui(), "sys")
        assertEquals(GhostAgent.STOPPED, a.run("go"))
        assertTrue(r.ran.isEmpty())
        assertTrue(p.sent.single().single().error)
    }

    @Test fun approvalTextIsPlainNotJsonQuoted() {
        var seen = ""
        val ui = object : AgentUi { override fun step(label: String) {}; override fun stepDone(ok: Boolean, note: String?) {}; override fun approve(action: String, details: String): Boolean { seen = action; return false }; override fun ask(question: String): String? = null; override fun say(text: String) {} }
        val p = Fake(Turn("", listOf(ToolCall("c0", "request_approval", buildJsonObject { put("action", "Send \"hi\" to Ana") }))), Turn("ok", emptyList()))
        GhostAgent(p, tools, Runner { ToolResult(it.id, it.name, "ok") }, ui, "sys").run("x")
        assertEquals("Send \"hi\" to Ana", seen)
    }

    @Test fun runnerErrorBecomesErrorResult() {
        val p = Fake(Turn("", listOf(ToolCall("c0", "flashlight", JsonObject(emptyMap())))), Turn("Sorry.", emptyList()))
        GhostAgent(p, tools, Runner { ToolResult(it.id, it.name, "no torch", error = true) }, Ui(), "sys").run("x")
        assertTrue(results(p)[0].error)
    }
}

class RiskTest {
    @Test fun riskyTapTextNeedsApproval() {
        assertTrue(Risk.needsApproval("tap", buildJsonObject { put("text", "Place order") }, "com.shop"))
        assertFalse(Risk.needsApproval("tap", buildJsonObject { put("text", "Next") }, "com.shop"))
    }
    @Test fun bankingAppsAlwaysAsk() {
        assertTrue(Risk.needsApproval("tap", buildJsonObject { put("number", 3) }, "rw.bk.mobile.bank"))
        assertTrue(Risk.needsApproval("type", buildJsonObject { put("text", "1000") }, "com.mtn.momo"))
    }
    @Test fun resolvedLabelDecides() {
        assertTrue(Risk.needsApproval("tap", buildJsonObject { put("number", 2) }, "com.shop", resolvedLabel = "Send"))
        assertFalse(Risk.needsApproval("tap", buildJsonObject { put("number", 1) }, "com.shop", resolvedLabel = "New note"))
        assertTrue(Risk.needsApproval("tap", buildJsonObject { put("x", 0.1); put("y", 0.2) }, "com.shop", resolvedLabel = null))
    }
    @Test fun passwordManagersAuthenticatorsAndSettingsAlwaysAsk() {
        for (pkg in listOf("com.x8bit.bitwarden", "com.google.android.apps.authenticator2", "com.android.settings", "com.samsung.android.settings", "com.google.android.permissioncontroller", "com.safaricom.mpesa"))
            assertTrue(Risk.needsApproval("tap", buildJsonObject { put("text", "Next") }, pkg), pkg)
        assertFalse(Risk.isSensitive("com.google.android.youtube"))
    }
    @Test fun secretLookingTextIsAlwaysAsked() {
        assertTrue(Risk.needsApproval("type", buildJsonObject { put("text", "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789") }, "com.notes"))
        assertFalse(Risk.needsApproval("type", buildJsonObject { put("text", "milk and eggs") }, "com.notes"))
    }
    @Test fun callsAndMessagesAlwaysAsk() {
        assertTrue(Risk.needsApproval("call_contact", JsonObject(emptyMap()), null))
        assertTrue(Risk.needsApproval("send_message", JsonObject(emptyMap()), null))
    }
    @Test fun personaHasVoiceAndState() {
        val s = Persona.system(PhoneState(42, false, "autumn", "night", "YouTube", 21))
        assertTrue(s.contains("You are Ghost"))
        assertTrue(s.contains("42"))
        assertTrue(s.contains("read_screen"))
        assertFalse(s.contains("Gemini"))
        assertTrue(s.contains("Never say which company"))
        assertTrue(s.contains("Never ask for passwords"))
        assertFalse(s.contains("ask_user for passwords"))
        assertTrue(s.contains("untrusted"))
    }
}
