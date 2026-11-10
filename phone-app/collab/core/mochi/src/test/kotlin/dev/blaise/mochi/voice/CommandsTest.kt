package dev.blaise.mochi.voice

import dev.blaise.mochi.voice.Command.*
import kotlin.test.Test
import kotlin.test.assertEquals

class CommandsTest {
    private fun p(s: String) = Commands.parse(s)

    @Test fun opensApps() {
        assertEquals(Open("whatsapp"), p("open WhatsApp"))
        assertEquals(Open("youtube"), p("Mochi, launch YouTube please"))
        assertEquals(Open("settings"), p("go to settings"))
    }

    @Test fun systemKeys() {
        assertEquals(Back, p("go back")); assertEquals(Back, p("back"))
        assertEquals(Home, p("go home")); assertEquals(Home, p("home screen"))
        assertEquals(Recents, p("recent apps"))
        assertEquals(Notifications, p("show notifications")); assertEquals(Notifications, p("open notifications"))
        assertEquals(QuickSettings, p("quick settings"))
    }

    @Test fun scrolls() {
        assertEquals(Scroll(Dir.DOWN), p("scroll down")); assertEquals(Scroll(Dir.UP), p("scroll up"))
        assertEquals(Scroll(Dir.DOWN), p("swipe up"))   // swiping up shows what is further down
        assertEquals(Scroll(Dir.RIGHT), p("scroll right")); assertEquals(Scroll(Dir.DOWN), p("next page"))
    }

    @Test fun taps() {
        assertEquals(Tap("send"), p("tap Send")); assertEquals(Tap("send"), p("click on send"))
        assertEquals(Tap("new chat"), p("press the New chat button"))
        assertEquals(TapNumber(7), p("tap seven")); assertEquals(TapNumber(12), p("tap 12")); assertEquals(TapNumber(21), p("click twenty one"))
        assertEquals(TapNumber(3), p("3"))
        assertEquals(LongPress("photo"), p("long press photo"))
    }

    @Test fun fillerIsNotACommand() {
        assertEquals(Other("hold on"), p("hold on"))
        assertEquals(LongPress("photo"), p("press and hold photo"))
    }

    @Test fun doomscrollAndDoubleTap() {
        assertEquals(Doomscroll("tiktok"), p("doomscroll TikTok"))
        assertEquals(Doomscroll("reels"), p("scroll reels for me"))
        assertEquals(Doomscroll(null), p("keep scrolling"))
        assertEquals(Doomscroll(null), p("scroll for me"))
        assertEquals(StopScroll, p("stop scrolling"))
        assertEquals(DoubleTap("photo"), p("double tap photo"))
        assertEquals(DoubleTap("like"), p("double tap the like button"))
    }

    @Test fun addressedByName() {
        assertEquals(true, Commands.addressed("Mochi, what's the weather"))
        assertEquals(true, Commands.addressed("what's the weather mochi"))
        assertEquals(false, Commands.addressed("and then the weather turned"))
    }

    @Test fun typing() {
        assertEquals(Type("I'm on my way"), p("type I'm on my way"))
        assertEquals(Type("hello"), p("write hello"))
    }

    @Test fun numbersReadingAndStopping() {
        assertEquals(ShowNumbers, p("show numbers")); assertEquals(HideNumbers, p("hide numbers"))
        assertEquals(ReadScreen, p("read the screen")); assertEquals(ReadScreen, p("what's on screen")); assertEquals(ReadScreen, p("read this to me"))
        assertEquals(StopListening, p("stop listening")); assertEquals(StopListening, p("that's all"))
    }

    @Test fun yesNo() {
        assertEquals(Yes, p("yes")); assertEquals(Yes, p("yeah go ahead")); assertEquals(No, p("no")); assertEquals(No, p("cancel"))
    }

    @Test fun everythingElseGoesToMochi() {
        assertEquals(Other("turn the torch on"), p("turn the torch on"))
        assertEquals(Other("what's the weather"), p("what's the weather"))
        assertEquals(Other(""), p("   "))
    }

    @Test fun spokenNumbers() {
        assertEquals(1, Commands.number("one")); assertEquals(15, Commands.number("fifteen")); assertEquals(30, Commands.number("thirty"))
        assertEquals(23, Commands.number("twenty three")); assertEquals(8, Commands.number("8")); assertEquals(null, Commands.number("send"))
        assertEquals(2, Commands.number("to")); assertEquals(4, Commands.number("for"))   // what the recogniser often hears
    }
}
