package com.ghostprime.connector

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// Which requests go straight to the laptop, and which the phone's own AI has to look at first.
class LaptopTest {
    @Test fun plainlyForTheLaptop() {
        for ((said, sent) in listOf(
            "Open my slides on my laptop" to "Open my slides",
            "on my laptop, play some jazz" to "Play some jazz",
            "Tell my laptop to download the new drivers" to "Download the new drivers",
            "my pc: what's the weather" to "What's the weather",
            "laptop open YouTube" to "Open YouTube",
            "Lock my laptop" to "Lock this computer",
            "shut down the computer." to "Shut down this computer"))
            assertEquals(said, sent, Laptop.direct(said))
    }

    @Test fun notForTheLaptopAlone() {
        for (said in listOf(
            "Open YouTube",
            "computer science homework",
            "Open this on my laptop", // something on the phone's screen
            "Close it on my laptop", // what is "it"?
            "Set an alarm and open my slides on my laptop")) // one for each
            assertEquals(said, null, Laptop.direct(said))
        assertEquals("while talking with the laptop, \"it\" is there", "Close it", Laptop.direct("Close it on my laptop", talking = true))
    }

    @Test fun spokenOf() {
        assertTrue(Laptop.mentioned("Send this to my laptop"))
        assertFalse(Laptop.mentioned("Find a cheap laptop"))
    }

    @Test fun markdownIsLeftOut() = assertEquals("Files\nTwo bold ones: a.txt", Laptop.plain("## Files\nTwo **bold** ones: `a.txt`"))
}
