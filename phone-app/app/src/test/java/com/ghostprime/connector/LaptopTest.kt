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
            "shut down the computer." to "Shut down this computer",
            "Could you lock my laptop?" to "Lock this computer",
            "Restart the PC please" to "Restart this computer",
            "Can you open my slides on my laptop?" to "Open my slides",
            "Please pause the music on the computer" to "Pause the music",
            "Play some jazz on my laptop please" to "Play some jazz",
            "Put on some music on my laptop" to "Put on some music",
            "Print the invoice using my computer" to "Print the invoice",
            "Search for cheap flights to Nairobi on my laptop" to "Search for cheap flights to Nairobi",
            "Take a screenshot on my laptop" to "Take a screenshot",
            "Write an email to Paul on my laptop" to "Write an email to Paul",
            "Write an essay about volcanoes on my laptop" to "Write an essay about volcanoes",
            "Close Chrome on my laptop, please!" to "Close Chrome",
            "Hey Ghost, next slide on my laptop" to "Next slide",
            "Pause on my laptop" to "Pause",
            "Turn the volume down on my pc" to "Turn the volume down",
            "On my computer find the invoice from May" to "Find the invoice from May",
            "On my laptop, can you close Chrome" to "Close Chrome",
            "On my laptop, how much space is left?" to "How much space is left?",
            "Ask my computer to check the disk space" to "Check the disk space",
            "Could you tell my laptop to stop the music" to "Stop the music",
            "Get my laptop to connect to the projector" to "Connect to the projector",
            "Laptop, what's the weather tomorrow?" to "What's the weather tomorrow?",
            "Computer, louder" to "Louder",
            "my laptop: volume down" to "Volume down",
            "My laptop, how full is the disk?" to "How full is the disk?",
            "laptop turn up the volume" to "Turn up the volume"))
            assertEquals(said, sent, Laptop.direct(said))
    }

    @Test fun notForTheLaptopAlone() {
        for (said in listOf(
            "Open YouTube",
            "computer science homework",
            "Open this on my laptop", // something on the phone's screen
            "Close it on my laptop", // what is "it"?
            "Set an alarm and open my slides on my laptop", // one for each
            // About the laptop, not for it to do.
            "What's wrong with my computer?",
            "Write an email to Paul about the problem with my laptop",
            "Help me with my computer",
            "What's on my laptop?",
            "Is Word on my laptop?",
            "Is Ghost-Prime running on my laptop?",
            "How do I install Zoom on my laptop?",
            "Show me how to install Zoom on my laptop",
            "Check if Word is on my laptop",
            "I spilled tea on my laptop",
            "There's a virus on my laptop",
            "On my laptop the screen is broken, what can I do?",
            "My laptop, the one from work, is slow",
            "My laptop is slow",
            "Should I restart my laptop?",
            "Where did I leave my laptop?",
            "Buy a bag for my laptop",
            // Something for the phone in which a laptop comes up.
            "Write to Paul about the crack on my laptop",
            "Text Marie that I'm working on my laptop",
            "Remind me to open my slides on my laptop",
            "Play some music while I'm working on my laptop",
            "Order a sticker to put on my laptop",
            "Take a photo of the sticker on my laptop",
            "Get my laptop to the repair shop",
            "Get my laptop to work again",
            "Turn on my laptop", // it can't hear that
            "Shut down my laptop at ten", // not now
            "Send this to my laptop",
            // No laptop in it, or not yours.
            "Set an alarm for seven",
            "Call Mum",
            "Find a cheap laptop",
            "computer shop near me",
            "PC set up guide",
            "MAC make up shops in Kigali"))
            assertEquals(said, null, Laptop.direct(said))
        assertEquals("while talking with the laptop, \"it\" is there", "Close it", Laptop.direct("Close it on my laptop", talking = true))
    }

    @Test fun spokenOf() {
        assertTrue(Laptop.mentioned("Send this to my laptop"))
        assertFalse(Laptop.mentioned("Find a cheap laptop"))
    }

    @Test fun markdownIsLeftOut() = assertEquals("Files\nTwo bold ones: a.txt", Laptop.plain("## Files\nTwo **bold** ones: `a.txt`"))
}
