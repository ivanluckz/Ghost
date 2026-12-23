package com.ghostprime.connector

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import java.util.Locale

// The Assistant tab's voice, both ways, with what Android already has (free, no key).

/** The language you speak to it. Google's recogniser, which most phones have, knows all of these. */
object Spoken {
    val TAGS = listOf("", "en-US", "fr-FR", "rw-RW", "sw-TZ", "de-DE")

    fun name(tag: String): String = (if (tag.isEmpty()) Locale.getDefault() else Locale.forLanguageTag(tag)).getDisplayLanguage(Locale.ENGLISH).ifEmpty { "English" }
    fun name(c: Context) = name(Prefs.spoken(c))

    fun ask(c: Context): Intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
        .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
        .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        .apply { Prefs.spoken(c).takeIf { it.isNotEmpty() }?.let { putExtra(RecognizerIntent.EXTRA_LANGUAGE, it) } }

    /** What to say when the recogniser answers that it can't do this language, or null for its other errors. */
    fun problem(c: Context, error: Int) = when (error) {
        SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED -> "This phone's speech recogniser doesn't know ${name(c)}. Update the Google app, or pick another language in the Assistant settings."
        SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "This phone hasn't downloaded ${name(c)} for listening yet. Try again with the internet on."
        else -> null
    }
}

/** Keeps listening until switched off: every sentence is handed over as it ends, then it listens
 *  again, so you can say several tasks in a row. Silence switches it off. Main thread only. */
class Ears(
    private val ctx: Context, // an Activity can also ask for the microphone permission
    private val onText: (String) -> Unit,
    private val onChange: (on: Boolean, partial: String) -> Unit,
    private val onProblem: (String) -> Unit,
    private val mayResume: () -> Boolean = { true } // still in view, when Ghost-Prime has finished speaking
) {
    companion object {
        const val REQ_MIC = 7004
        /** The one that is listening now, whichever screen it belongs to. */
        @Volatile var active: Ears? = null; private set
        /** Was listening when Ghost-Prime began to speak; goes on afterwards. */
        var resume: Ears? = null
    }

    private val ui = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    var on = false
        private set(v) {
            field = v
            // The recogniser and "Hey Ghost" can't share the mic.
            if (v) active = this else if (active === this) active = null
            if (v) { WakeService.hold(this); Overlay.show("ears", Overlay.Mood.LISTENING, "Listening…") }
            else { WakeService.release(this); Overlay.clear("ears"); Overlay.level(0f) }
        }
    /** True in the middle of a sentence. Read by the agent's thread, which waits for the end of it. */
    @Volatile var hearing = false; private set

    fun toggle() = if (on) finish() else start()

    fun start() {
        if (on || !mayResume()) return
        active?.cancel()
        if (!SpeechRecognizer.isRecognitionAvailable(ctx)) {
            onProblem("This phone has no speech recogniser (install or enable Google speech services).")
            return
        }
        if (ctx.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            if (ctx is Activity) ctx.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
            else onProblem("Open Ghost-Prime once and tap the mic there, to allow the microphone.")
            return
        }
        on = true
        onChange(true, "")
        listen()
    }

    /** The user is done: what was already said still counts. */
    private fun finish() {
        on = false
        recognizer?.stopListening()
        onChange(false, "")
    }

    /** Off now, and drop whatever was half said. */
    fun cancel() {
        ui.removeCallbacksAndMessages(null)
        hearing = false
        recognizer?.cancel()
        if (on) { on = false; onChange(false, "") }
    }

    fun destroy() {
        cancel()
        recognizer?.destroy()
        recognizer = null
    }

    private fun listen() {
        val r = recognizer ?: SpeechRecognizer.createSpeechRecognizer(ctx).also {
            it.setRecognitionListener(listener)
            recognizer = it
        }
        r.startListening(Spoken.ask(ctx))
    }

    private fun words(b: Bundle?) = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty().trim()

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {}
        override fun onBeginningOfSpeech() { hearing = true }
        override fun onRmsChanged(rmsdB: Float) { if (on) Overlay.level((rmsdB + 2f) / 12f) } // Google's runs from about -2 to 10
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
        override fun onPartialResults(partialResults: Bundle?) {
            val t = words(partialResults)
            if (on && t.isNotEmpty()) { Overlay.show("ears", Overlay.Mood.LISTENING, t); onChange(true, t) }
        }

        override fun onResults(results: Bundle?) {
            val t = words(results)
            if (on) { Overlay.show("ears", Overlay.Mood.LISTENING, "Listening…"); onChange(true, "") }
            if (t.isNotEmpty()) onText(t)
            hearing = false // after onText, so the sentence is queued before the agent moves on
            // A short gap: some recognisers answer "busy" when restarted inside their own callback.
            if (on) ui.postDelayed({ if (on) listen() }, 120)
        }

        override fun onError(error: Int) {
            hearing = false
            if (!on) return
            on = false
            onChange(false, "")
            when (error) {
                SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> {} // just silence
                SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> onProblem("Speech needs the internet on this phone.")
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> onProblem(if (ctx is Activity) "Microphone permission is off." else "This phone blocks the mic outside the app. Switch on “Hey Ghost” in Ghost-Prime's settings: that allows it.")
                else -> onProblem(Spoken.problem(ctx, error) ?: "Listening stopped (code $error). Tap the mic to try again.")
            }
        }
    }
}

/** Reads replies aloud with Android's text to speech. Started on first use. Main thread only. */
class Mouth(private val ctx: Context) {
    private val ui = Handler(Looper.getMainLooper())
    private var tts: TextToSpeech? = null
    private var ready = false
    private var waiting: String? = null
    private var after: () -> Unit = {}
    private var renewed = false // for this text
    /** An engine that is gone never says that a sentence is over: the light would stay, and "Hey Ghost" deaf. */
    private val watch = object : Runnable { override fun run() { if (tts?.isSpeaking == true) ui.postDelayed(this, 3000) else finished() } }

    fun say(text: String, done: () -> Unit) {
        val t = text.replace(Regex("[*`#_]+"), "").trim().take(600)
        after = done
        renewed = false
        if (t.isEmpty()) return finished()
        if (tts == null) begin(t) else if (ready) speak(t) else waiting = t
    }

    private fun begin(t: String) {
        waiting = t
        tts = TextToSpeech(ctx) { status -> ui.post { started(status) } }
    }

    private fun started(status: Int) {
        val t = tts ?: return
        if (status != TextToSpeech.SUCCESS) { // no engine on this phone: the text is on screen anyway
            t.shutdown(); tts = null; waiting = null
            return finished()
        }
        ready = true
        t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) {}
            override fun onDone(id: String?) { ui.post { finished() } }
            @Deprecated("Deprecated in Java")
            override fun onError(id: String?) { ui.post { finished() } }
        })
        waiting?.let { waiting = null; speak(it) } // which may put it there again
    }

    /** False when nobody could understand it: answers come in the language you speak, and this phone has no voice for that one. */
    private fun voice(): Boolean {
        val t = tts ?: return false
        val picked = Prefs.spoken(ctx)
        if (picked.isNotEmpty()) return t.setLanguage(Locale.forLanguageTag(picked)) >= TextToSpeech.LANG_AVAILABLE
        // An engine without the phone's language would stay silent; English is what the replies mostly are.
        if (t.setLanguage(Locale.getDefault()) < TextToSpeech.LANG_AVAILABLE) t.setLanguage(Locale.ENGLISH)
        return true
    }

    private fun speak(t: String) {
        // An update of its app takes the engine away for good, and Android doesn't tell. Any call shows it.
        if (tts?.stop() != TextToSpeech.SUCCESS && !renewed) {
            renewed = true
            ready = false
            tts?.shutdown()
            return begin(t)
        }
        if (!voice()) return finished() // the text is on screen
        WakeService.hold(this) // or it would wake itself
        Overlay.show("mouth", Overlay.Mood.TALKING, t)
        if (tts?.speak(t, TextToSpeech.QUEUE_FLUSH, null, "ghost") != TextToSpeech.SUCCESS) return finished()
        ui.removeCallbacks(watch)
        ui.postDelayed(watch, 3000)
    }

    private fun quiet() { ui.removeCallbacks(watch); WakeService.release(this); Overlay.clear("mouth") }

    private fun finished() { quiet(); val f = after; after = {}; f() }

    fun hush() {
        waiting = null
        after = {}
        tts?.stop()
        quiet()
    }

    fun shutdown() {
        hush()
        tts?.shutdown()
        tts = null
        ready = false
    }
}
