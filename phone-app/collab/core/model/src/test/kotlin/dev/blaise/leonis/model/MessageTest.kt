package dev.blaise.leonis.model

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlin.test.Test
import kotlin.test.assertEquals

class MessageTest {
    @Test
    fun `message round-trips through json`() {
        val original = Message(Role.USER, "hello leonis")
        val json = Json.encodeToString(original)
        assertEquals(original, Json.decodeFromString<Message>(json))
    }
}
