package dev.blaise.leonis.remote

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertIs
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

/** v2 P7: phone control codecs, tree serializer, safety gate and handler. */
class PhoneControlTest {
    private fun args(block: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit) = buildJsonObject(block)
    private fun ok(cmd: String, a: JsonObject) = (PhoneCommandCodec.parse(cmd, a) as PhoneCommandCodec.Parsed.Ok).command
    private fun bad(cmd: String, a: JsonObject) = (PhoneCommandCodec.parse(cmd, a) as PhoneCommandCodec.Parsed.Bad).error

    @Test
    fun `codecs parse every command and reject bad arguments`() {
        assertEquals(PhoneCommand.Tree(20_000), ok("tree", JsonObject(emptyMap())))
        assertEquals(PhoneCommand.Tree(60_000), ok("tree", args { put("maxChars", 999_999) }))
        assertEquals(PhoneCommand.TapRef(3), ok("tap", args { put("ref", 3) }))
        assertEquals(PhoneCommand.TapAt(Frac(0.5, 0.25)), ok("tap", args { put("x", 0.5); put("y", 0.25) }))
        assertEquals(
            PhoneCommand.Swipe(Frac(0.5, 0.8), Frac(0.5, 0.2), 3000),
            ok("swipe", args { putJsonObject("from") { put("x", 0.5); put("y", 0.8) }; putJsonObject("to") { put("x", 0.5); put("y", 0.2) }; put("durationMs", 10_000) }),
        )
        assertEquals(PhoneCommand.Type(2, "hi", true), ok("type", args { put("ref", 2); put("text", "hi"); put("confirmed", true) }))
        assertEquals(PhoneCommand.Type(null, "hi", false), ok("type", args { put("text", "hi") }))
        assertEquals(PhoneCommand.Key(SystemKey.NOTIFICATIONS), ok("key", args { put("key", "notifications") }))
        assertEquals(PhoneCommand.OpenPackage("com.spotify.music"), ok("open", args { put("package", "com.spotify.music") }))
        assertEquals(PhoneCommand.OpenUrl("https://example.org"), ok("open", args { put("url", "https://example.org") }))
        assertEquals(PhoneCommand.Screenshot(1080, 70), ok("screenshot", JsonObject(emptyMap())))
        assertTrue(bad("tap", args { put("x", 1.5); put("y", 0.1) }).startsWith("bad arguments"))
        assertTrue(bad("tap", args { put("ref", 0) }).startsWith("bad arguments"))
        assertTrue(bad("key", args { put("key", "power") }).startsWith("bad arguments"))
        assertTrue(bad("open", args { put("url", "file:///sdcard/x") }).contains("http"))
        assertTrue(bad("open", args { put("url", "https://a"); put("package", "a.b") }).contains("exactly one"))
        assertTrue(bad("type", JsonObject(emptyMap())).contains("text"))
        assertEquals("unsupported: battery", bad("battery", JsonObject(emptyMap())))
        assertFalse(PhoneCommand.Type(1, "secret", false).toString().contains("secret"))
    }

    private val screen = UiNode(
        id = 0, className = "android.widget.FrameLayout", bounds = Bounds(0, 0, 1000, 2000),
        children = listOf(
            UiNode(1, "android.widget.LinearLayout", bounds = Bounds(0, 0, 1000, 2000), children = listOf(
                UiNode(2, "android.widget.TextView", text = "Sign in", bounds = Bounds(0, 140, 1000, 180)),
                UiNode(3, "android.widget.EditText", text = "me@x.org", desc = "Email", bounds = Bounds(100, 300, 900, 420), editable = true, focused = true),
                UiNode(4, "android.widget.EditText", text = "hunter2", bounds = Bounds(100, 520, 900, 600), editable = true, password = true),
                UiNode(5, "android.widget.Button", text = "Next\n  now", bounds = Bounds(400, 1820, 600, 1900), clickable = true),
                UiNode(6, "android.widget.Button", text = "Hidden", bounds = Bounds(0, 0, 0, 0), clickable = true),
            )),
        ),
    )

    @Test
    fun `tree serializer numbers interactive nodes, never shows password text, and caps size`() {
        val t = TreeSerializer.serialize(screen, "com.example", 1000, 2000)
        assertEquals(
            listOf(
                "TextView \"Sign in\" (0.50,0.08)",
                "[1] EditText \"me@x.org · Email\" (0.50,0.18) editable focused",
                "[2] EditText \"password\" (0.50,0.28) editable password",
                "[3] Button \"Next now\" (0.50,0.93) clickable",
            ),
            t.text.lines(),
        )
        assertEquals(mapOf(1 to 3, 2 to 4, 3 to 5), t.refs)
        assertEquals(setOf(2), t.passwords)
        assertFalse(t.text.contains("hunter2"))
        assertFalse(t.truncated)
        val j = t.toJson()
        assertEquals("com.example", j["pkg"]!!.jsonPrimitive.content)
        assertEquals(listOf(2), j["passwords"]!!.jsonArray.map { it.jsonPrimitive.content.toInt() })
        val small = TreeSerializer.serialize(screen, "com.example", 1000, 2000, maxChars = 60)
        assertTrue(small.truncated)
        assertTrue(small.text.length <= 60)
        assertEquals(TreeSnapshot(null, "", emptyMap(), emptySet(), false), TreeSerializer.serialize(null, null, 1, 1))
        assertEquals(1080 to 540, scaledSize(2160, 1080, 1080))
        assertEquals(500 to 300, scaledSize(500, 300, 1080))
    }

    @Test
    fun `gate needs the toggle and the service, sessions idle out, stop answers stopped by user`() {
        val g = ControlGate()
        assertTrue(g.admit(0)!!.contains("off in the Spectre app"))
        g.setEnabled(true)
        assertTrue(g.admit(0)!!.contains("accessibility service"))
        g.serviceOn = true
        assertNull(g.admit(1000))
        assertTrue(g.sessionActive)
        assertFalse(g.tick(1000 + ControlGate.IDLE_MS - 1))
        assertTrue(g.tick(1000 + ControlGate.IDLE_MS))
        assertFalse(g.sessionActive)
        assertNull(g.admit(500_000))
        g.stop()
        assertEquals(ControlGate.STOPPED, g.admit(500_001))
        assertFalse(g.enabled)
        g.setEnabled(true)
        assertNull(g.admit(500_002))
    }

    private class FakeActuator : PhoneActuator {
        val did = mutableListOf<String>()
        var fg = "com.example"
        override fun tree(maxChars: Int) = TreeSnapshot(fg, "[1] EditText \"password\" (0.50,0.50) editable password\n[2] Button \"OK\" (0.50,0.90) clickable", mapOf(1 to 41, 2 to 42), setOf(1), false)
        override fun tapNode(nodeId: Int): String? { did += "tap#$nodeId"; return null }
        override fun tapAt(at: Frac): String? { did += "tapAt ${at.x},${at.y}"; return null }
        override fun swipe(from: Frac, to: Frac, durationMs: Long): String? { did += "swipe $durationMs"; return null }
        override fun type(nodeId: Int?, text: String): String? { did += "type#$nodeId ${text.length}"; return null }
        override fun isPassword(nodeId: Int?) = nodeId == 41
        override fun key(key: SystemKey): String? { did += "key $key"; return null }
        override fun openPackage(pkg: String): String? = if (pkg == "no.such.app") "not installed: $pkg" else { did += "open $pkg"; fg = pkg; null }
        override fun openUrl(url: String): String? { did += "url $url"; return null }
        override fun screenshot(maxPx: Int, quality: Int) = Shot("/9j/AAAA", 540, 1080)
        override fun foreground() = fg
    }

    @Test
    fun `handler gates, maps refs, refuses unconfirmed password typing, and reports the foreground app`() {
        var now = 0L
        val sessions = mutableListOf<Boolean>()
        val gate = ControlGate()
        val act = FakeActuator()
        val h = PhoneControlHandler(gate, { act }, { now }, { sessions += it })
        assertEquals("phone control is off in the Spectre app", h.handle("tree", JsonObject(emptyMap())).error)
        gate.setEnabled(true); gate.serviceOn = true
        assertTrue(h.handle("tap", args { put("ref", 2) }).error!!.contains("run phone.tree"))
        val tree = h.handle("tree", JsonObject(emptyMap()))
        assertTrue(tree.ok)
        assertEquals(listOf(true), sessions)
        assertTrue(h.handle("tap", args { put("ref", 2) }).ok)
        assertEquals("tap#42", act.did.last())
        val refused = h.handle("type", args { put("ref", 1); put("text", "pw") })
        assertFalse(refused.ok)
        assertTrue(refused.error!!.contains("password field"))
        assertTrue(h.handle("type", args { put("ref", 1); put("text", "pw"); put("confirmed", true) }).ok)
        assertEquals("type#41 2", act.did.last())
        val opened = h.handle("open", args { put("package", "com.spotify.music") })
        assertEquals("com.spotify.music", opened.data!!.jsonObject["pkg"]!!.jsonPrimitive.content)
        assertEquals("not installed: no.such.app", h.handle("open", args { put("package", "no.such.app") }).error)
        val shot = h.handle("screenshot", JsonObject(emptyMap()))
        assertEquals("/9j/AAAA", shot.data!!.jsonObject["base64"]!!.jsonPrimitive.content)
        now += ControlGate.IDLE_MS
        h.tick()
        assertEquals(listOf(true, false), sessions)
        gate.stop()
        assertEquals("stopped by user", h.handle("key", args { put("key", "back") }).error)
        val noService = PhoneControlHandler(ControlGate().apply { setEnabled(true); serviceOn = true }, { null })
        assertTrue(noService.handle("tree", JsonObject(emptyMap())).error!!.contains("accessibility service"))
        assertIs<DeviceCommandHandler>(h)
    }
}
