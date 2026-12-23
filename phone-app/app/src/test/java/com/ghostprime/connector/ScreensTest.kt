package com.ghostprime.connector

import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.ScrollView
import android.widget.TextView
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner

// Opens the real app, by Night and by Day, and saves what each screen shows in app/build/screens. The pictures are for
// people; what a computer can judge is checked: everything is there, nothing hides behind a bar, no text is cut off.
@RunWith(ParameterizedRobolectricTestRunner::class)
class ScreensTest(private val look: String) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun looks() = listOf(arrayOf("night"), arrayOf("day"))
    }

    @get:Rule val phone = Phone(night = look == "night")

    private val window get() = phone.activity.window.decorView
    private fun find(id: Int) = phone.activity.findViewById<View>(id)
    private fun says(vararg words: String) = window.words().let { all -> for (w in words) assertTrue("\"$w\" is not in $all", all.any { w in it }) }

    /** The steps shown, with how each went: "Done: Opening YouTube". */
    private fun steps() = window.all().mapNotNull { it.contentDescription?.toString() }.filter { Regex("(Done|Failed|Running): .*").matches(it) }.toList()

    private fun picture(name: String) {
        phone.picture("$name-$look")
        assertEquals("behind a bar", emptyList<String>(), window.covered(phone.free()))
        assertEquals("cut off", emptyList<String>(), window.cut())
    }

    /** Types into the Assistant's box and presses Send. */
    private fun ask(words: String) {
        val pane = find(R.id.assistantPane)
        pane.all().filterIsInstance<EditText>().first { it.isShown && it.hint == "Ask Ghost-Prime…" }.setText(words)
        press("Send")
    }

    private fun press(what: String) {
        window.all().first { it.isShown && it.isClickable && (it.contentDescription == what || (it as? TextView)?.text?.toString() == what) }.performClick()
        phone.rest()
    }

    @Test fun everythingIsThere() {
        phone.open()
        for (id in listOf(R.id.headMark, R.id.headerDot, R.id.headerStatus, R.id.headNew, R.id.headSettings, R.id.tabAssistant, R.id.tabConnection, R.id.tabControl,
            R.id.assistantPane, R.id.connectionPane, R.id.controlPane, R.id.linkDot, R.id.linkStatus, R.id.linkDetail, R.id.start, R.id.stop, R.id.accessibility, R.id.a11yStatus,
            R.id.screen, R.id.screenStatus, R.id.pastePair, R.id.host, R.id.port, R.id.token, R.id.save, R.id.deviceLine, R.id.controlBanner, R.id.chatScroll, R.id.chatList,
            R.id.chatEmpty, R.id.confirmList, R.id.chips, R.id.taskInput, R.id.mic, R.id.send))
            assertNotNull(phone.app.resources.getResourceEntryName(id), find(id))
    }

    @Test fun assistant() {
        phone.open()
        says("What should I do for you?", "Find lo-fi music", "Talk", "Just do it", "Add an API key in Settings")
        picture("assistant")
    }

    @Test fun connection() {
        phone.open()
        phone.tap(R.id.tabConnection)
        says("Not paired", "Start connector", "Turn on")
        picture("connection")
        find(R.id.connectionPane).all().filterIsInstance<ScrollView>().first().fullScroll(View.FOCUS_DOWN)
        phone.rest()
        picture("connection-end")
    }

    @Test fun controlWithoutLaptop() {
        phone.open()
        phone.tap(R.id.tabControl)
        phone.until("the hint to pair") { find(R.id.controlBanner).isShown }
        says("Pair with your laptop on the Connection tab first.", "Open YouTube")
        picture("control-unpaired")
    }

    @Test fun control() = FakeLaptop(
        chat = listOf(
            "user" to "Clean up my Downloads folder",
            "system" to "Reading Downloads",
            "assistant" to "There are **214 files**. 38 of them are installers you've already run, 2.6 GB together. Shall I delete those and sort the rest by month?",
            "user" to "Yes, do that"),
        asks = listOf("Delete 38 files?" to "Old installers in Downloads, 2.6 GB. They go to the recycle bin.")
    ).use { laptop ->
        phone.pair(laptop)
        phone.open()
        phone.tap(R.id.tabControl)
        phone.until("the laptop's chat and its question") { (find(R.id.chatList) as ViewGroup).childCount == 5 && find(R.id.confirmList).isShown }
        (find(R.id.taskInput) as EditText).setText("And empty the bin afterwards")
        phone.rest()
        says("Yes, do that", "Delete 38 files?", "Control laptop · 1 waiting")
        picture("control")
    }

    @Test fun settings() {
        phone.open()
        phone.tap(R.id.headSettings)
        says("“Hey Ghost”", "Floating ghost")
        picture("settings")
        val scroll = find(R.id.assistantPane).all().filterIsInstance<ScrollView>().first()
        val card = scroll.all().first { it is TextView && it.text == "Settings" }.parent as View
        scroll.scrollTo(0, card.bottom - scroll.height)
        phone.rest()
        picture("settings-end")
    }

    @Test fun chat() {
        val ai = FakeAi(
            Turn("", listOf(use("open_app", "name" to "Spotify"))),
            Turn("", listOf(use("open_app", "name" to "YouTube"), use("type", "text" to "lo-fi music", "submit" to true))),
            Turn("", listOf(use("tap", "number" to 2))),
            Turn("Playing lofi hip hop radio. Spotify isn't on this phone, so I used YouTube.", emptyList()),
            Turn("", listOf(use("open_app", "name" to "Amazon"), use("type", "text" to "Sony WH-1000XM5", "submit" to true))),
            Turn("", listOf(use("request_approval", "action" to "Buy Sony WH-1000XM5 for $279.99", "details" to "Amazon · to your home address · card ending in 4242"))),
            Turn("", listOf(use("ask_user", "question" to "Amazon wants the 6-digit code it just texted you. What is it?"))),
            Turn("Ordered. It should arrive on Friday.", emptyList()))
        phone.ai(ai)
        phone.accessibility()
        phone.open()
        phone.otherApp("YouTube", "com.google.android.youtube", "lofi hip hop radio")
        ask("Play some lo-fi music")
        phone.until("the first answer") { !Engine.running }
        phone.rest()
        assertEquals(listOf("Failed: Opening Spotify", "Done: Opening YouTube", "Done: Typing \"lo-fi music\"", "Done: Tapping \"lofi hip hop radio\""), steps())
        says("Play some lo-fi music", "No app called \"Spotify\" is installed", "Playing lofi hip hop radio.", "4 steps")
        picture("chat")

        phone.otherApp("Amazon", "com.amazon.mShop.android", "Sony WH-1000XM5")
        ask("Buy me the Sony WH-1000XM5")
        phone.until("the approval card") { Engine.question != null }
        phone.rest()
        assertEquals(listOf("Done: Opening Amazon", "Done: Typing \"Sony WH-1000XM5\"", "Running: Asking you to approve"), steps().takeLast(3))
        says("Approve this action?", "Buy Sony WH-1000XM5 for $279.99", "Nothing happens until you choose.", "Waiting for you")
        picture("approval")

        press("Approve")
        phone.until("the question") { Engine.question != null }
        phone.rest()
        assertTrue("the AI hears the yes", ai.given.any { it.startsWith("Approved.") })
        says("Approved", "Ghost-Prime asks")
        picture("question")

        window.all().filterIsInstance<EditText>().first { it.isShown && it.hint == "Your answer" }.setText("123456")
        press("Answer")
        phone.until("the second answer") { !Engine.running }
        phone.rest()
        assertTrue("the AI hears the code", "The user answered: 123456" in ai.given)
        says("Ordered. It should arrive on Friday.")
    }
}
