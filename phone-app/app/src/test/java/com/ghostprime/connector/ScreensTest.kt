package com.ghostprime.connector

import android.Manifest
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.graphics.drawable.InsetDrawable
import android.net.Uri
import android.os.Bundle
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.text.Spanned
import android.text.style.ForegroundColorSpan
import android.view.KeyEvent
import android.view.View
import android.view.ViewGroup
import android.widget.EditText
import android.widget.TextView
import androidx.appcompat.app.AlertDialog
import androidx.test.core.app.ActivityScenario
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.ParameterizedRobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowSpeechRecognizer
import java.net.UnknownHostException
import java.util.concurrent.CountDownLatch

// Opens the real app, by Night and by Day, and saves what each screen shows in app/build/screens. The pictures are for
// people; what a computer can judge is checked: everything is there, nothing hides behind a bar, no text is cut off, each can be read,
// and whatever can be tapped is as large as a fingertip and has a name.
@RunWith(ParameterizedRobolectricTestRunner::class)
class ScreensTest(private val look: String) {
    companion object {
        @JvmStatic
        @ParameterizedRobolectricTestRunner.Parameters(name = "{0}")
        fun looks() = listOf(arrayOf("night"), arrayOf("day"))
    }

    @get:Rule val phone = Phone(night = look == "night")
    /** An AI that thinks for a long time does so until this opens. */
    private val thought = CountDownLatch(1)
    @After fun endOfThought() = thought.countDown()

    private val window get() = phone.activity.window.decorView
    private fun find(id: Int) = phone.activity.findViewById<View>(id)
    private val pages get() = listOf(R.id.assistantPage, R.id.connectionPane, R.id.chatScroll).map { find(it) as Page }
    private val panes get() = listOf(R.id.assistantPane, R.id.controlPane).map { find(it) as Pane }.filter { it.isShown }

    /** To the end of what scrolls: a page or the settings. It only glides when it is drawn. */
    private fun toEnd(p: Page) { p.toEnd(); phone.rest(); phone.shot(); phone.rest() }
    private fun says(vararg words: String) = window.words().let { all -> for (w in words) assertTrue("\"$w\" is not in $all", all.any { w in it }) }

    /** The steps shown, with how each went: "Done: Opening YouTube". */
    private fun steps() = window.all().mapNotNull { it.contentDescription?.toString() }.filter { Regex("(Done|Failed|Running): .*").matches(it) }.toList()

    private fun picture(name: String) {
        phone.rest(); phone.shot(); phone.rest() // what glides has arrived
        val holes = phone.picture("$name-$look").pixels().count { it ushr 24 != 255 }
        assertEquals("$name: you can see through the window", 0, holes)
        assertEquals("$name: behind a bar", emptyList<String>(), window.covered(phone.free()))
        assertEquals("$name: cut off", emptyList<String>(), window.cut())
        assertEquals("$name: hard to tap", emptyList<String>(), window.awkward())
        assertEquals("$name: hard to read", emptyList<String>(), phone.faint(*readable().toTypedArray()))
    }

    /** The words that must be easy to read: all that float, and of what scrolls those that nothing covers and that don't dissolve just now.
     *  (Not the ones in two colours: they stay when the words are taken away for measuring.) */
    private fun readable(): List<View> {
        val far = Gp.px(phone.app, 14)
        val form = panes.firstNotNullOfOrNull { it.form }?.takeIf { it.isShown }
        fun View.isIn(v: View?) = generateSequence(this) { it.parent as? View }.any { it === v }
        fun View.words() = all().filterIsInstance<TextView>().filter { it.isShown && (it.text as? Spanned)?.getSpans(0, it.text.length, ForegroundColorSpan::class.java).isNullOrEmpty() }
        fun Page.words(top: Int, end: Int) = (this as View).words().filter { v -> v.place().let { it.top >= top && it.bottom <= end } }
        val floating = (listOf(find(R.id.head)) + panes).flatMap { it.words() }.filter { !it.isIn(form) }
        if (form != null) return floating + form.words(form.place().top + form.verticalFadingEdgeLength, form.place().bottom - form.verticalFadingEdgeLength)
        val top = maxOf(find(R.id.head).place().bottom, panes.maxOfOrNull { if (it.up.height > 0) it.up.place().bottom else 0 } ?: 0)
        val end = panes.firstOrNull()?.down?.place()?.top ?: phone.free().bottom
        return floating + pages.first { it.isShown }.words(top + far, end - far)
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
        says("What should I do for\u00a0you?", "Find lo-fi music", "Talk", "Just do it", "Add an API key in Settings")
        picture("assistant")
    }

    @Test fun connection() {
        phone.open()
        phone.tap(R.id.tabConnection)
        says("Not paired", "Start connector", "Turn on")
        picture("connection")
        toEnd(find(R.id.connectionPane) as Page)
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
        says("Yes, do that", "Delete 38 files?", "Control laptop\n1 waiting")
        picture("control")
    }

    @Test fun settings() {
        phone.open()
        phone.tap(R.id.headSettings)
        says("“Hey Ghost”", "Floating ghost", "Auto draws what this phone keeps smooth. Right now: Full.")
        picture("settings")
        for ((word, line) in listOf("Full" to "The edges bend what is behind them, and the middle is frosted.", "Off" to "Nothing shows through.", "Frosted" to "Only frosted: less work for this phone.")) {
            press(word)
            says(line)
            picture("settings-${word.lowercase()}")
        }
        press("Auto")
        toEnd(panes.first().form!!)
        assertEquals("the last button is there", emptyList<String>(), listOf(window.all().first { it.isShown && (it as? TextView)?.text == "Save" }).filter { !phone.free().contains(it.place()) }.map { "$it" })
        picture("settings-end")

        for ((label, name) in listOf("AI" to "settings-list", "Language you speak" to "settings-spoken")) {
            window.list(label).performClick()
            phone.rest()
            phone.picture("$name-$look", phone.windows.last())
            phone.windows.last().let { it.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_DOWN, KeyEvent.KEYCODE_BACK)); it.dispatchKeyEvent(KeyEvent(KeyEvent.ACTION_UP, KeyEvent.KEYCODE_BACK)) }
            phone.rest()
        }
    }

    /** A question in a window of its own is of the same glass, only solid: that window has nothing to look through. */
    @Test fun dialog() = ActivityScenario.launch<MainActivity>(Intent(Intent.ACTION_VIEW, Uri.parse("ghostprime://pair?host=evil.example&port=80&token=x"), phone.app, MainActivity::class.java)).use {
        phone.rest()
        val dialog = ShadowDialog.getLatestDialog() as AlertDialog
        val own = dialog.window!!.decorView
        own.offsetTopAndBottom(-own.top) // Robolectric puts it below the status bar of its own window
        phone.picture("dialog-$look", own)
        assertEquals("cut off", emptyList<String>(), own.cut())
        assertEquals("hard to read", emptyList<String>(), phone.faint(own))
        assertEquals("hard to tap", emptyList<String>(), own.awkward())
        assertEquals(GlassBody.SOLID, ((own.background as InsetDrawable).drawable as GlassDrawable).body)
        dialog.dismiss()
    }

    @Test fun offline() {
        phone.ai(FakeAi())
        AiClient.open = { throw UnknownHostException("no such host") }
        Engine.makeProvider = { _, _, _, _ -> AiClient.create("gemini", "a-key", "m", "") }
        phone.open()
        phone.accessibility()
        ask("Find me a café that is open now")
        phone.until("the wait") { Engine.offline }
        phone.rest()
        says("Waiting for the internet", "Then it goes on where it was")
        picture("offline")
        Engine.stopAll()
        phone.until("the end") { !Engine.running }
    }

    /** The screens in the other two kinds of glass. The rest of the pictures show the whole of it. */
    @Test fun frosted() = otherGlass("frosted")
    @Test fun off() = otherGlass("solid")

    private fun otherGlass(word: String) = FakeLaptop(listOf("user" to "Clean up my Downloads folder", "system" to "Reading Downloads", "assistant" to "There are 214 files. ".repeat(20)),
        listOf("Delete 38 files?" to "Old installers in Downloads, 2.6 GB.")).use { laptop ->
        Glass.choose(phone.app, word)
        phone.ai(FakeAi(Turn("It is a long story. ".repeat(40), emptyList()), Turn("", listOf(use("request_approval", "action" to "Buy it", "details" to "With the card ending in 4242")))))
        phone.accessibility()
        phone.open()
        picture("$word-assistant")
        phone.tap(R.id.tabConnection)
        picture("$word-connection")
        phone.tap(R.id.tabAssistant)
        ask("Tell me about it")
        phone.until("the first answer") { !Engine.running }
        ask("Buy it then")
        phone.until("the approval card") { Engine.question != null }
        picture("$word-approval")
        phone.pair(laptop)
        phone.until("the laptop's question") { (find(R.id.confirmList) as ViewGroup).childCount == 1 }
        assertEquals("a question of the laptop shows on every tab", "Control laptop\n1 waiting", (find(R.id.tabControl) as TextView).text.toString())
        picture("$word-laptop-waits")
        phone.tap(R.id.tabControl)
        phone.until("the laptop's chat") { (find(R.id.chatList) as ViewGroup).childCount == 4 }
        picture("$word-control")
    }

    /** What the run island and the composer look like while a task runs, with more to come, and when it was stopped. */
    @Test fun running() {
        val ai = FakeAi(Turn("", listOf(use("open_app", "name" to "Nowhere"))), Turn("", listOf(use("open_app", "name" to "Nowhere else"))))
        phone.ai(object : Provider by ai {
            override fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit): Turn {
                if (ai.given.size > 1) thought.await() // after the first step
                return ai.call(system, tools, wait)
            }
        })
        phone.accessibility()
        phone.open()
        phone.slowly()
        ask("Play some lo-fi music")
        phone.until("the first step") { Engine.steps == 1 && ai.given.size > 1 }
        says("Working on it", "Step 1")
        picture("working")
        ask("Then set a timer for an hour and turn the brightness down")
        ask("And read me the news")
        val next = window.all().filterIsInstance<TextView>().first { it.isShown && it.text.startsWith("Next (2): Then set a timer") }
        assertEquals("Send is Stop while the box is empty", "Stop", window.all().last { it.isShown && it.isClickable && it.contentDescription in listOf("Stop", "Send") }.contentDescription)
        picture("queue")
        (next.parent as View).performClick()
        phone.rest()
        assertTrue("a tap clears what comes next", Engine.queue.isEmpty() && !next.isShown)
        Engine.stopAll()
        thought.countDown()
        phone.until("the end") { !Engine.running }
        says("Stopped. Nothing more will happen.")
        picture("stopped")
    }

    @Test fun listening() {
        val google = ComponentName("com.google.android.tts", "com.google.android.tts.Recognizer")
        shadowOf(phone.app.packageManager).run { addServiceIfNotPresent(google); addIntentFilterForService(google, IntentFilter(RecognitionService.SERVICE_INTERFACE)) }
        shadowOf(phone.app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        phone.open()
        val box = find(R.id.assistantPane).all().filterIsInstance<EditText>().first { it.isShown }
        press("Speak tasks")
        assertEquals("Listening… say one task after another", box.hint)
        shadowOf(ShadowSpeechRecognizer.getLatestSpeechRecognizer()).triggerOnPartialResults(Bundle().apply { putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Open YouTube and look for")) })
        assertEquals("Open YouTube and look for", box.hint)
        picture("listening")
        phone.tap(R.id.tabControl)
        assertEquals("the microphone never stays on behind another tab", null, Ears.active)
        phone.tap(R.id.mic)
        assertEquals("Listening…", (find(R.id.taskInput) as EditText).hint)
        picture("listening-control")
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
