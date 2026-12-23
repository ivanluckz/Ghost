package com.ghostprime.connector

import android.graphics.Rect
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import java.net.HttpURLConnection
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.LinkedBlockingQueue

/** The floating ghost at the edge of the screen, and while a task has to wait. */
@RunWith(AndroidJUnit4::class)
class GhostPetTest {
    @get:Rule val phone = Phone()

    /** With gestures a finger that comes in from the edge goes Back in the app underneath, unless a window asks for that place. The ghost
     *  sits right there, and is to be pulled away. */
    @Test fun atTheEdgeAFingerTakesTheGhostAndDoesntGoBack() {
        phone.accessibility()
        val g = phone.ghost!!
        val asked = Rect().also { all -> g.systemGestureExclusionRects.forEach(all::union) }
        assertEquals("all of it", Rect(0, 0, g.width, g.height), asked)
        assertTrue("Android gives no more than 200 dp of an edge", g.height <= Gp.px(phone.app, 200))
    }

    /** An AI that can't be reached until there is internet, and then thinks until it is told its next turn. */
    private class FarAi : Provider {
        @Volatile var internet = false
        val turns = LinkedBlockingQueue<Turn>()
        override val history = JSONArray()
        override fun user(text: String, image: String?) {}
        override fun results(results: List<ToolResult>) {}
        override fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit): Turn {
            if (!internet) throw AiClient.NoLine("https://ai.test/v1", "Unable to resolve host \"ai.test\"")
            while (true) { turns.poll()?.let { return it }; wait(10, "") }
        }
        fun open(url: String) = if (!internet) throw UnknownHostException(url) else object : HttpURLConnection(URL(url)) {
            override fun getResponseCode() = 204
            override fun connect() {}
            override fun disconnect() {}
            override fun usingProxy() = false
        }
    }

    @Test fun whileATaskWaitsForTheInternetItRests() {
        val ai = FarAi()
        phone.ai(ai)
        AiClient.open = ai::open
        phone.accessibility()
        val drop = phone.ghost!!.all().filterIsInstance<GhostDrop>().first()
        fun title(): String {
            phone.ghost!!.finger(60f to 60f); phone.rest(900)
            return phone.card!!.all().filterIsInstance<TextView>().first().text.toString().also { phone.ghost!!.finger(60f to 60f); phone.rest(900) }
        }

        Engine.submit("What is new in Kigali?")
        phone.until("the wait") { Engine.offline }
        assertNull("no light that says it works", drop.mood)
        assertEquals("Waiting for the internet", title())
        Engine.submit("And in Huye?")
        assertEquals("Waiting for the internet · 1 next", title())
        phone.rest(13_000)
        assertTrue("it dozes, as it does when nobody needs it", drop.dozing)

        ai.internet = true
        phone.until("the internet") { !Engine.offline }
        assertEquals("it goes on", Overlay.Mood.WORKING, drop.mood)
        assertTrue("awake", !drop.dozing)
        assertEquals("Working · step 1 · 1 next", title())
        ai.turns += Turn("A new market.", emptyList()); ai.turns += Turn("Nothing.", emptyList())
        phone.until("the end") { !Engine.running }
        assertNull(drop.mood)
    }
}
