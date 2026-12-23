package com.ghostprime.connector

import android.view.View
import android.widget.EditText
import android.widget.TextView
import androidx.test.ext.junit.runners.AndroidJUnit4
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Shadows.shadowOf
import java.io.ByteArrayInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.net.UnknownHostException
import java.util.concurrent.CopyOnWriteArrayList

/** The model is picked from a list, and the AI itself says what is in it. */
@RunWith(AndroidJUnit4::class)
class ModelsTest {
    @get:Rule val phone = Phone()

    private val seen = CopyOnWriteArrayList<String>()
    private val window get() = phone.activity.window.decorView
    private fun shown(words: String) = window.all().filterIsInstance<TextView>().any { it.isShown && words in it.text }
    private fun rows() = window.list("Model").adapter.let { a -> List(a.count) { a.getItem(it).toString() } }
    private fun pick(row: String) { window.list("Model").setSelection(rows().indexOf(row).also { assertTrue("$row in ${rows()}", it >= 0) }); phone.rest() }
    private fun typed() = window.all().filterIsInstance<EditText>().filter { it.isShown && it.hint == "The model's exact name" }
    private fun ai(p: String) { window.list("AI").setSelection(AiClient.PROVIDERS.keys.indexOf(p)); phone.rest() }

    private fun answer(code: Int, json: String) {
        AiClient.open = { url ->
            object : HttpURLConnection(URL(url)) {
                override fun connect() {}
                override fun disconnect() {}
                override fun usingProxy() = false
                override fun getResponseCode(): Int { seen += "$requestMethod $url ${getRequestProperty("x-goog-api-key") ?: getRequestProperty("x-api-key")}"; return code }
                override fun getInputStream() = ByteArrayInputStream(json.toByteArray())
                override fun getErrorStream() = ByteArrayInputStream(json.toByteArray())
            }
        }
    }

    private val google = """{"models":[
        {"name":"models/gemini-3.8-flash","displayName":"Gemini 3.8 Flash","supportedGenerationMethods":["generateContent"]},
        {"name":"models/gemini-3.10-pro","displayName":"Gemini 3.10 Pro","supportedGenerationMethods":["generateContent","countTokens"]},
        {"name":"models/gemini-3.9-pro","displayName":"Gemini 3.9 Pro","supportedGenerationMethods":["generateContent"]},
        {"name":"models/gemini-3.9-pro-001","displayName":"Gemini 3.9 Pro","supportedGenerationMethods":["generateContent"]},
        {"name":"models/gemini-3.8-flash-tts","displayName":"Speech","supportedGenerationMethods":["generateContent"]},
        {"name":"models/gemini-embedding-2","displayName":"Embedding","supportedGenerationMethods":["embedContent"]},
        {"name":"models/gemma-4","displayName":"Gemma 4","supportedGenerationMethods":["generateContent"]}]}"""
    private val key = "AIza-a-key-that-is-long-enough"

    private fun open(saved: String = key) {
        Prefs.saveAi(phone.app, "gemini", saved, "gemini-3.8-flash")
        phone.open()
        phone.tap(R.id.headSettings)
    }

    @Test fun aKeySaysWhatItCanUse() {
        answer(200, google)
        phone.open()
        assertTrue("nothing is asked before the settings open", seen.isEmpty())
        Prefs.saveAi(phone.app, "gemini", "", "gemini-3.8-flash")
        phone.tap(R.id.headSettings)
        assertEquals(listOf("Gemini 3.8 Flash · fast", "Gemini Flash · always the newest", "Gemini Pro · always the newest", "Another model…"), rows())
        assertTrue("nor without a key", seen.isEmpty())
        window.all().filterIsInstance<EditText>().first { it.isShown && it.hint == "API key" }.setText(key) // pasted, not saved
        phone.until("the list") { shown("All that your key can use") }
        assertEquals(listOf("Gemini 3.8 Flash · fast", "Gemini Flash · always the newest", "Gemini Pro · always the newest",
            "Gemini 3.10 Pro", "Gemini 3.9 Pro (gemini-3.9-pro-001)", "Gemini 3.9 Pro (gemini-3.9-pro)", "Another model…"), rows())
        assertEquals(listOf("GET https://generativelanguage.googleapis.com/v1beta/models?pageSize=200 $key"), seen)
        assertTrue("nobody has to type", typed().none())
        phone.picture("settings-models")
        window.list("Model").performClick(); phone.rest()
        phone.picture("settings-models-open", shadowOf(phone.app).latestPopupWindow.contentView.rootView)
    }

    @Test fun aPickCountsAtOnce() {
        answer(200, google)
        open()
        phone.until("the list") { rows().size > 4 }
        pick("Gemini 3.10 Pro")
        assertEquals("gemini-3.10-pro", Prefs.aiModel(phone.app, "gemini"))
        assertEquals("the key stays", key, Prefs.aiKey(phone.app, "gemini"))
        assertTrue(shown("Your next message goes to Gemini 3.10 Pro"))
        phone.tap(R.id.headSettings); phone.tap(R.id.headSettings)
        assertEquals("Gemini 3.10 Pro", window.list("Model").selectedItem)
    }

    @Test fun claude() {
        answer(200, """{"data":[{"id":"claude-opus-5-6","display_name":"Claude Opus 5.6"},{"id":"claude-haiku-5-5","display_name":"Claude Haiku 5.5"},{"id":"claude-opus-5","display_name":"Claude Opus 5"}]}""")
        open("")
        ai("anthropic")
        assertEquals(5, rows().size)
        pick("Haiku 5.5 · fastest, costs least")
        assertEquals("not saved before there is a key", "claude-opus-5-6", Prefs.aiModel(phone.app, "anthropic"))
        window.all().filterIsInstance<EditText>().first { it.isShown && it.hint == "API key" }.setText(key)
        phone.until("the list") { shown("All that your key can use") }
        assertEquals("what this key can't use is gone", listOf("Opus 5.6 · for hard tasks", "Haiku 5.5 · fastest, costs least", "Opus 5", "Another model…"), rows())
        assertEquals("the pick is still there", "Haiku 5.5 · fastest, costs least", window.list("Model").selectedItem)
        window.button("Save").performClick(); phone.rest()
        assertEquals(listOf("anthropic", "claude-haiku-5-5"), listOf(Prefs.provider(phone.app), Prefs.aiModel(phone.app, "anthropic")))
        assertEquals(listOf("GET https://api.anthropic.com/v1/models?limit=100 $key"), seen)
    }

    @Test fun aNameThatIsNotInTheList() {
        answer(200, google)
        open()
        phone.until("the list") { rows().size > 4 }
        pick("Another model…")
        assertEquals("nothing changes yet", "gemini-3.8-flash", Prefs.aiModel(phone.app, "gemini"))
        typed().single().setText("gemini-next")
        phone.look(night = true) // the screen is built anew
        window.button("Save").performClick(); phone.rest()
        assertEquals("gemini-next", Prefs.aiModel(phone.app, "gemini"))
        phone.tap(R.id.headSettings)
        assertEquals("from then on it is one of them", "gemini-next", window.list("Model").selectedItem)
        assertTrue(typed().none())
    }

    @Test fun withoutTheListThereAreTheUsualOnes() {
        AiClient.open = { seen += it; throw UnknownHostException() }
        open()
        phone.until("the reason") { shown("I couldn't get the list for your key") }
        assertEquals(4, rows().size)
        answer(400, """{"error":{"message":"API key not valid."}}""")
        phone.tap(R.id.headSettings); phone.tap(R.id.headSettings)
        phone.until("what Google says") { shown("API key not valid.") }
        assertFalse("never the key", window.all().filterIsInstance<TextView>().any { it !is EditText && key in it.text })
    }

    @Test fun azureKeepsTheDeploymentsYouUsed() {
        Models.deployed(phone.app, "luna", false)
        Models.deployed(phone.app, "sol", true)
        Prefs.saveAi(phone.app, "azure", key, "sol", "https://my-res.openai.azure.com/openai/v1")
        phone.open(); phone.tap(R.id.headSettings)
        val list = window.list("Deployment")
        assertEquals(listOf("sol", "luna", "Another deployment…"), List(list.adapter.count) { list.adapter.getItem(it) })
        assertEquals("sol", list.selectedItem)
        Models.deployed(phone.app, "terra", false)
        assertEquals("another resource has others", listOf("terra"), Models.of(phone.app, "azure").map { it.id })
        assertEquals(View.VISIBLE, list.visibility)
    }
}
