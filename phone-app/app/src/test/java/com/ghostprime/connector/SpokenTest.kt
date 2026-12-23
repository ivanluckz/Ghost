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
