package dev.blaise.mochi.brain

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue

class JobsTest {
    @Test fun catalogueHasTheSpecsJobs() {
        val names = Jobs.ALL.map { it.name }
        for (n in listOf("open_app", "flashlight", "do_not_disturb", "open_panel", "set_brightness", "set_alarm", "remind_me", "call_contact", "send_message", "phone_status", "list_notifications", "open_notification", "dismiss_notification", "read_screen", "tap", "type", "swipe", "press", "request_approval", "ask_user")) assertTrue(n in names, n)
    }
    @Test fun notificationJobsAreAllInTheCatalogue() { assertTrue(Jobs.NOTIFICATIONS.all { n -> Jobs.ALL.any { it.name == n } }) }
    @Test fun everyJobHasADescription() { for (t in Jobs.ALL) assertTrue(t.description.length > 10, t.name) }
    @Test fun describeIsMochisWords() {
        assertEquals("Turning the torch on", Jobs.describe(ToolCall("c", "flashlight", buildJsonObject { put("on", true) })))
        assertEquals("Opening YouTube", Jobs.describe(ToolCall("c", "open_app", buildJsonObject { put("name", "YouTube") })))
        assertEquals("Clearing notification #2", Jobs.describe(ToolCall("c", "dismiss_notification", buildJsonObject { put("number", 2) })))
        assertEquals("Reading the screen", Jobs.describe(ToolCall("c", "read_screen", JsonObject(emptyMap()))))
    }
}
