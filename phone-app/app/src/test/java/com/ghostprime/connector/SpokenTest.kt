package com.ghostprime.connector

import android.Manifest
import android.content.ComponentName
import android.content.IntentFilter
import android.os.Bundle
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import org.robolectric.annotation.Config
import org.robolectric.annotation.Implementation
import org.robolectric.annotation.Implements
import org.robolectric.shadows.ShadowSpeechRecognizer
import org.robolectric.shadows.ShadowTextToSpeech
import java.util.Locale

/** The language you speak to it: what the recogniser is asked for, what is read aloud, and what the AI is told. */
@RunWith(AndroidJUnit4::class)
class SpokenTest {
    @get:Rule val phone = Phone()

    private val heard = ArrayList<String>()
    private val problems = ArrayList<String>()

    @Before fun aMicrophone() {
        shadowOf(phone.app).grantPermissions(Manifest.permission.RECORD_AUDIO)
        val google = ComponentName("com.google.android.googlequicksearchbox", "Recognition")
        shadowOf(phone.app.packageManager).addServiceIfNotPresent(google)
        shadowOf(phone.app.packageManager).addIntentFilterForService(google, IntentFilter(RecognitionService.SERVICE_INTERFACE))
    }

    private fun listen(): ShadowSpeechRecognizer {
        Ears(phone.app, { heard += it }, { _, _ -> }, { problems += it }).start()
        phone.rest()
        return shadowOf(ShadowSpeechRecognizer.getLatestSpeechRecognizer())
    }

    @Test fun pickedInTheSettings() {
        phone.open()
        phone.tap(R.id.headSettings)
        fun list() = phone.front.list("Language you speak")
        assertEquals("The phone's own (English)", list().selectedItem)
        assertEquals("looking at the settings changes nothing", "", Prefs.spoken(phone.app))
        assertEquals(listOf("The phone's own (English)", "English", "French", "Kinyarwanda", "Swahili", "German"), (0 until list().count).map { list().getItemAtPosition(it) })
        list().setSelection(3)
        phone.rest()
        assertEquals("rw-RW", Prefs.spoken(phone.app))
        phone.look(night = false) // a new screen, as when the phone turns or goes to Day
        assertEquals("rw-RW", Prefs.spoken(phone.app))
        if (phone.front.all().filterIsInstance<TextView>().none { it.isShown && it.text.toString() == "Language you speak" }) phone.tap(R.id.headSettings)
        assertEquals("Kinyarwanda", list().selectedItem)
        list().setSelection(0)
        phone.rest()
        assertEquals("", Prefs.spoken(phone.app))
    }

    @Test fun theRecogniserIsAskedForIt() {
        assertNull("the phone's own language, as always", listen().lastRecognizerIntent.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE))
        Ears.active?.cancel()
        Prefs.saveSpoken(phone.app, "rw-RW")
        val ears = listen()
        assertEquals("rw-RW", ears.lastRecognizerIntent.getStringExtra(RecognizerIntent.EXTRA_LANGUAGE))
        ears.triggerOnResults(Bundle().apply { putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf("Fungura YouTube")) })
        phone.rest()
        assertEquals(listOf("Fungura YouTube"), heard)
        ears.triggerOnError(SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED)
        phone.rest()
        assertEquals(listOf("This phone's speech recogniser doesn't know Kinyarwanda. Update the Google app, or pick another language in the Assistant settings."), problems)
        assertNull("and it stops", Ears.active)
    }

    @Test fun readingAloud() {
        var done = 0
        val mouth = Mouth(phone.app)
        fun say(words: String): String? {
            mouth.say(words) { done++ }
            phone.rest()
            val tts = shadowOf(ShadowTextToSpeech.getLastTextToSpeechInstance())
            tts.onInitListener.onInit(TextToSpeech.SUCCESS)
            phone.rest()
            return tts.lastSpokenText.also { tts.clearLastSpokenText() }
        }
        assertEquals("the phone's own", "It is late.", say("It is late."))
        Prefs.saveSpoken(phone.app, "rw-RW")
        assertNull("no voice for it: better quiet than read wrongly", say("Saa yakererewe."))
        assertEquals("but it goes on, or it would never listen again", 2, done)
        ShadowTextToSpeech.addLanguageAvailability(Locale.forLanguageTag("rw-RW"))
        assertEquals("Saa yakererewe.", say("Saa yakererewe."))
        assertEquals("rw", shadowOf(ShadowTextToSpeech.getLastTextToSpeechInstance()).currentLanguage.language)
        mouth.shutdown()
    }

    /** A speech engine that talks until it is told to stop, or until its app is updated: then every call fails and nobody is told (Android 11 and 15). */
    @Implements(TextToSpeech::class)
    class Voice : ShadowTextToSpeech() {
        var gone = false
        val said = ArrayList<String>()
        @Implementation public override fun speak(text: CharSequence?, mode: Int, params: Bundle?, id: String?) =
            if (gone) TextToSpeech.ERROR else TextToSpeech.SUCCESS.also { said += text.toString() }
        @Implementation fun isSpeaking() = !gone && said.isNotEmpty()
        @Implementation public override fun stop() = if (gone) TextToSpeech.ERROR else super.stop()
        @Implementation public override fun setLanguage(l: Locale?) = if (gone) TextToSpeech.LANG_NOT_SUPPORTED else super.setLanguage(l)
    }

    private fun engine(): Voice {
        phone.rest()
        val v = shadowOf(ShadowTextToSpeech.getLastTextToSpeechInstance()) as Voice
        if (v.said.isEmpty()) v.onInitListener.onInit(TextToSpeech.SUCCESS)
        phone.rest()
        return v
    }

    // Google's updates itself now and then. From then on nothing was read aloud any more, until the phone started again.
    @Config(shadows = [Voice::class])
    @Test fun anUpdateOfTheSpeechEngine() {
        ShadowTextToSpeech.addLanguageAvailability(Locale.forLanguageTag("rw-RW"))
        for (picked in listOf("", "rw-RW")) {
            Prefs.saveSpoken(phone.app, picked)
            var done = 0
            val mouth = Mouth(phone.app)
            mouth.say("One.") { done++ }
            val old = engine()
            assertEquals(listOf("One."), old.said)
            old.gone = true
            mouth.say("Two.") { done++ }
            assertEquals(listOf("Two."), engine().said)

            engine().gone = true
            mouth.say("Three.") { done++ }
            phone.rest()
            (shadowOf(ShadowTextToSpeech.getLastTextToSpeechInstance()) as Voice).run { gone = true; onInitListener.onInit(TextToSpeech.SUCCESS) }
            phone.rest()
            assertEquals("a second one that fails is enough", 1, done)
            mouth.shutdown()

            val first = Mouth(phone.app)
            first.say("Four.") { done++ }
            phone.rest()
            (shadowOf(ShadowTextToSpeech.getLastTextToSpeechInstance()) as Voice).run { gone = true; onInitListener.onInit(TextToSpeech.SUCCESS) }
            assertEquals("gone before its first word", listOf("Four."), engine().said)
            first.shutdown()
        }
    }

    // Until then the light stays, the screen stays on, and "Hey Ghost" hears nothing.
    @Config(shadows = [Voice::class])
    @Test fun aSentenceThatIsCutOffIsOver() {
        var done = 0
        val mouth = Mouth(phone.app)
        mouth.say("A long story.") { done++ }
        val v = engine()
        phone.rest(60_000)
        assertEquals("it has all the time it needs", 0, done)
        v.gone = true
        phone.rest(5000)
        assertEquals(1, done)
        phone.rest(60_000)
        assertEquals("once", 1, done)
        mouth.shutdown()
    }

    @Test fun theAiIsTold() {
        val told = ArrayList<String>()
        phone.ai(object : Provider {
            override val history = JSONArray()
            override fun user(text: String, image: String?) {}
            override fun results(results: List<ToolResult>) {}
            override fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit) = Turn("Yego.", emptyList()).also { told += system }
        })
        phone.open()
        phone.accessibility()
        for (tag in listOf("", "rw-RW")) {
            Prefs.saveSpoken(phone.app, tag)
            Engine.submit("Mwaramutse, umeze ute uyu munsi?")
            phone.until("the answer") { !Engine.running }
        }
        assertTrue("stops in that language too", listOf("Hagarara", "Arrête!", "simama", "Stop.").all { STOP.matches(it) } && !STOP.matches("Hagarara, ubanze ufungure YouTube"))
        assertFalse(told[0], "The user speaks" in told[0])
        assertTrue(told[1], "The user speaks Kinyarwanda." in told[1])
    }
}
