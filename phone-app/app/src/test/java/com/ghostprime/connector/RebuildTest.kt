package com.ghostprime.connector

import android.os.Bundle
import android.os.Parcel
import android.widget.EditText
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric

/** Android builds the app's screen anew when Night comes, when battery saver goes on (that brings Night too) and when the letters get
 *  larger. What you were typing must be there again. */
@RunWith(AndroidJUnit4::class)
class RebuildTest {
    @get:Rule val phone = Phone()

    private val window get() = phone.activity.window.decorView
    private fun field(hint: String) = window.all().filterIsInstance<EditText>().first { it.hint?.toString() == hint }
    private val box get() = field("Ask Ghost-Prime…")
    private val form get() = phone.activity.findViewById<Pane>(R.id.assistantPane).form!!
    private fun press(what: String) { window.button(what).performClick(); phone.rest() }

    @Test fun aHalfTypedMessageStays() {
        phone.open()
        box.setText("Write to Aline that I'm")
        for (night in listOf(false, true)) {
            phone.look(night)
            assertEquals("Write to Aline that I'm", box.text.toString())
            assertEquals("and you can go on at its end", box.length(), box.selectionStart)
        }
        press("Send") // there is no key yet, so it comes back
        phone.look(false)
        assertEquals("once, not twice", "Write to Aline that I'm", box.text.toString())
        box.setText("")
        phone.look(true)
        assertEquals("", box.text.toString())
    }

    @Test fun openSettingsStayWithWhatIsntSavedYet() {
        phone.open()
        phone.tap(R.id.headSettings)
        window.list("AI").setSelection(AiClient.PROVIDERS.keys.indexOf("azure")); phone.rest()
        val typed = listOf("my-resource, or its whole address" to "school-ai", "API key" to "Kk11-not-a-real-key", "Its name in Azure, such as gpt-6-luna" to "luna")
        for ((hint, words) in typed) field(hint).setText(words)
        form.scrollTo(0, 900); phone.rest()
        assertEquals("it can be scrolled that far", 900, form.scrollY)

        for (night in listOf(false, true)) {
            phone.look(night); phone.shot(); phone.rest()
            assertTrue("still open: ${window.words()}", "Close settings" in window.all().filter { it.isShown }.mapNotNull { it.contentDescription?.toString() })
            assertEquals("where you were", 900, form.scrollY)
            assertEquals("Azure", window.list("AI").selectedItem.toString().substringBefore(' '))
            for ((hint, words) in typed) assertEquals(hint, words, field(hint).text.toString())
            assertEquals("none of it counts before you save it", "gemini" to "", Prefs.provider(phone.app) to Prefs.aiKey(phone.app, "azure"))
        }
        assertTrue("a key goes nowhere, not even to Android", "Kk11" !in kept().first)

        press("Close settings")
        phone.look(false)
        assertTrue("closed stays closed", window.all().filter { it.isShown }.none { it.contentDescription == "Close settings" })
        assertEquals("what is typed there waits all the same", "school-ai", field("my-resource, or its whole address").text.toString())
    }

    @Test fun aHalfTypedAnswerStays() {
        val ai = SlowAi()
        phone.accessibility(); phone.ai(ai); phone.open()
        fun asks(what: String) { ai.turns += Turn("", listOf(use("ask_user", "question" to what))); phone.until(what) { Engine.question?.text == what } }
        box.setText("Order the usual"); press("Send")
        asks("Which shop?")
        field("Your answer").setText("The one next to Kimiron")
        phone.look(false)
        assertEquals("The one next to Kimiron", field("Your answer").text.toString())
        press("Answer")
        asks("For how many people?")
        assertEquals("that was for the other question", "", field("Your answer").text.toString())
        phone.look(true)
        assertEquals("", field("Your answer").text.toString())
        ai.turns += Turn("Ordered.", emptyList())
        press("Stop")
    }

    @Test fun theOtherTabsToo() {
        phone.open()
        phone.tap(R.id.tabConnection)
        phone.activity.findViewById<EditText>(R.id.host).setText("192.168.1.44")
        phone.look(false)
        assertEquals("192.168.1.44", phone.activity.findViewById<EditText>(R.id.host).text.toString())
        phone.tap(R.id.tabControl)
        phone.activity.findViewById<EditText>(R.id.taskInput).setText("Open my")
        phone.look(true)
        assertEquals("Open my", phone.activity.findViewById<EditText>(R.id.taskInput).text.toString())
        assertTrue("the same tab", phone.activity.findViewById<EditText>(R.id.taskInput).isShown)
    }

    /** What Android keeps of the screen when it needs the memory, as text and as it is handed over. */
    private fun kept(): Pair<String, Bundle> {
        val b = Bundle()
        InstrumentationRegistry.getInstrumentation().callActivityOnSaveInstanceState(phone.activity, b)
        val p = Parcel.obtain()
        try { p.writeBundle(b); return p.marshall().let { String(it, Charsets.UTF_16LE) + String(it, Charsets.UTF_8) + String(it.drop(1).toByteArray(), Charsets.UTF_16LE) } to b } finally { p.recycle() }
    }

    /** A phone with little memory ends the app while another one is in front. Back in it, Android hands over what it kept. */
    @Test fun aHalfTypedMessageOutlivesTheApp() {
        phone.open()
        box.setText("Write to Aline that I'm")
        val (all, b) = kept()
        phone.close()
        val again = Robolectric.buildActivity(MainActivity::class.java).create(b).start().restoreInstanceState(b).postCreate(b).resume().visible()
        val words = again.get().window.decorView.all().filterIsInstance<EditText>().first { it.hint?.toString() == "Ask Ghost-Prime…" }.text.toString()
        again.pause().stop().destroy()
        assertEquals("Write to Aline that I'm", words)
        assertTrue("(what is handed over can be read here)", "Aline" in all)
    }
}
