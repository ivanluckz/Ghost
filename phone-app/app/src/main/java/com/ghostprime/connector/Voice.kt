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

/** Keeps listening until switched off: every sentence is handed over as it ends, then it listens
 *  again, so you can say several tasks in a row. Silence switches it off. Main thread only. */
class Ears(
    private val act: Activity,
    private val onText: (String) -> Unit,
    private val onChange: (on: Boolean, partial: String) -> Unit,
    private val onProblem: (String) -> Unit
) {
    companion object { const val REQ_MIC = 7004 }

    private val ui = Handler(Looper.getMainLooper())
    private var recognizer: SpeechRecognizer? = null
    var on = false; private set
    /** True in the middle of a sentence. Read by the agent's thread, which waits for the end of it. */
    @Volatile var hearing = false; private set

    fun toggle() = if (on) finish() else start()

    fun start() {
        if (on) return
        if (!SpeechRecognizer.isRecognitionAvailable(act)) {
            onProblem("This phone has no speech recogniser (install or enable Google speech services).")
            return
        }
        if (act.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            act.requestPermissions(arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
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
        val r = recognizer ?: SpeechRecognizer.createSpeechRecognizer(act).also {
            it.setRecognitionListener(listener)
            recognizer = it
        }
        r.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true))
    }

    private fun words(b: Bundle?) = b?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty().trim()

    private val listener = object : RecognitionListener {
        override fun onReadyForSpeech(params: Bundle?) {}
        override fun onBeginningOfSpeech() { hearing = true }
        override fun onRmsChanged(rmsdB: Float) {}
        override fun onBufferReceived(buffer: ByteArray?) {}
        override fun onEndOfSpeech() {}
        override fun onEvent(eventType: Int, params: Bundle?) {}
        override fun onPartialResults(partialResults: Bundle?) {
            val t = words(partialResults)
            if (on && t.isNotEmpty()) onChange(true, t)
        }

        override fun onResults(results: Bundle?) {
            val t = words(results)
            if (on) onChange(true, "")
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
                SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> onProblem("Microphone permission is off.")
                else -> onProblem("Listening stopped (code $error). Tap the mic to try again.")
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

    fun say(text: String, done: () -> Unit) {
        val t = text.replace(Regex("[*`#_]+"), "").trim().take(600)
        after = done
        if (t.isEmpty()) return finished()
        if (tts == null) {
            waiting = t
            tts = TextToSpeech(ctx) { status -> ui.post { started(status) } }
        } else if (ready) speak(t) else waiting = t
    }

    private fun started(status: Int) {
        val t = tts ?: return
        if (status != TextToSpeech.SUCCESS) { // no engine on this phone: the text is on screen anyway
            t.shutdown(); tts = null; waiting = null
            return finished()
        }
        ready = true
        // An engine without the phone's language would stay silent; English is what the replies mostly are.
        if (t.setLanguage(Locale.getDefault()) < TextToSpeech.LANG_AVAILABLE) t.setLanguage(Locale.ENGLISH)
        t.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) {}
            override fun onDone(id: String?) { ui.post { finished() } }
            @Deprecated("Deprecated in Java")
            override fun onError(id: String?) { ui.post { finished() } }
        })
        waiting?.let { speak(it) }
        waiting = null
    }

    private fun speak(t: String) {
        if (tts?.speak(t, TextToSpeech.QUEUE_FLUSH, null, "ghost") != TextToSpeech.SUCCESS) finished()
    }

    private fun finished() { val f = after; after = {}; f() }

    fun hush() {
        waiting = null
        after = {}
        tts?.stop()
    }

    fun shutdown() {
        hush()
        tts?.shutdown()
        tts = null
        ready = false
    }
}
