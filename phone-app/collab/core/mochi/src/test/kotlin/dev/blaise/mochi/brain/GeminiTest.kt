package dev.blaise.mochi.brain

import kotlinx.serialization.json.Json
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertTrue

class GeminiTest {
    private fun load(n: String) = Json.parseToJsonElement(javaClass.getResource("/gemini/$n.json")!!.readText()).jsonObject

    @Test fun urls() {
        val g = GeminiProtocol("gemini-3.5-flash-lite")
        assertEquals("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", g.url())
        assertTrue(g.url(stream = true).endsWith(":streamGenerateContent?alt=sse"))
    }

    @Test fun requestShape() {
        val g = GeminiProtocol("m")
        g.history += g.userTurn("hi", null)
        val b = g.requestBody("be kind", listOf(ToolDef("flashlight", "Torch on/off", buildJsonObject { put("on", buildJsonObject { put("type", "boolean") }) }, listOf("on"))))
        assertEquals("be kind", b["systemInstruction"]!!.jsonObject["parts"]!!.jsonArray[0].jsonObject["text"]!!.jsonPrimitive.content)
        val decl = b["tools"]!!.jsonArray[0].jsonObject["functionDeclarations"]!!.jsonArray[0].jsonObject
        assertEquals("OBJECT", decl["parameters"]!!.jsonObject["type"]!!.jsonPrimitive.content)
        assertEquals("BOOLEAN", decl["parameters"]!!.jsonObject["properties"]!!.jsonObject["on"]!!.jsonObject["type"]!!.jsonPrimitive.content)
    }

    @Test fun textReply() {
        val g = GeminiProtocol("m")
        val t = g.parseReply(load("reply-text"))
        assertEquals("Hello there.", t.text)
        assertTrue(t.calls.isEmpty())
        assertEquals("model", g.history.last()["role"]!!.jsonPrimitive.content)
    }

    @Test fun callWithoutIdGetsSynthetic() {
        val g = GeminiProtocol("m")
        val t = g.parseReply(load("reply-call"))
        assertEquals("flashlight", t.calls[0].name)
        assertEquals("c0", t.calls[0].id)
        assertEquals(true, t.calls[0].args["on"]!!.jsonPrimitive.boolean)
    }

    @Test fun textAndCallTogether() {
        val t = GeminiProtocol("m").parseReply(load("reply-text-and-call"))
        assertEquals("Turning it on.", t.text)
        assertEquals(1, t.calls.size)
    }

    @Test fun malformedCallIsNoAnswerButHistoryStaysValid() {
        val g = GeminiProtocol("m")
        val t = g.parseReply(load("reply-malformed"))
        assertTrue(t.text.startsWith("Mochi couldn't find an answer"))
        assertTrue(t.text.contains("MALFORMED_FUNCTION_CALL"))
        assertEquals("(no answer)", g.history.last()["parts"]!!.jsonArray[0].jsonObject["text"]!!.jsonPrimitive.content)
    }

    @Test fun blockedReplyNamesTheReason() { assertTrue(GeminiProtocol("m").parseReply(load("reply-blocked")).text.contains("SAFETY")) }

    @Test fun resultsTurnShape() {
        val g = GeminiProtocol("m")
        val r = g.resultsTurn(listOf(ToolResult("c0", "flashlight", "on", imageBase64 = "AAAA"), ToolResult("real-id", "x", "boom", error = true)))
        val parts = r["parts"]!!.jsonArray
        assertEquals("user", r["role"]!!.jsonPrimitive.content)
        assertFalse(parts[0].jsonObject["functionResponse"]!!.jsonObject.containsKey("id"))
        assertEquals("real-id", parts[1].jsonObject["functionResponse"]!!.jsonObject["id"]!!.jsonPrimitive.content)
        assertEquals("boom", parts[1].jsonObject["functionResponse"]!!.jsonObject["response"]!!.jsonObject["error"]!!.jsonPrimitive.content)
        assertEquals("image/jpeg", parts[2].jsonObject["inlineData"]!!.jsonObject["mimeType"]!!.jsonPrimitive.content)
    }

    @Test fun aBadKeyComesBackAs400AndIsStillAKeyError() {
        val g = GeminiProtocol("m")
        assertTrue(g.errorText(400, "API key not valid. Please pass a valid API key.").contains("key"))
        assertTrue(GeminiProtocol.isKeyError(400, "API key not valid. Please pass a valid API key."))
        assertTrue(GeminiProtocol.isKeyError(403, null))
        assertFalse(GeminiProtocol.isKeyError(400, "Invalid JSON payload"))
        assertTrue(g.errorText(400, "Invalid JSON payload").contains("400"))
    }

    @Test fun aCallWithoutANameIsDroppedNotACrash() {
        val body = Json.parseToJsonElement("{\"candidates\":[{\"content\":{\"role\":\"model\",\"parts\":[{\"text\":\"Hi\"},{\"functionCall\":{\"args\":{}}}]}}]}").jsonObject
        val t = GeminiProtocol("m").parseReply(body)
        assertEquals("Hi", t.text); assertTrue(t.calls.isEmpty())
    }

    @Test fun offlineSaysSoPlainly() { assertTrue(GeminiProtocol("m").errorText(0, "Unable to resolve host").contains("internet")) }

    @Test fun errorsInMochisVoice() {
        val g = GeminiProtocol("m")
        assertTrue(g.errorText(429, null).contains("free thinking"))
        assertTrue(g.errorText(403, "bad key").contains("key"))
        assertFalse(g.errorText(500, null).contains("Gemini"))
    }
}
