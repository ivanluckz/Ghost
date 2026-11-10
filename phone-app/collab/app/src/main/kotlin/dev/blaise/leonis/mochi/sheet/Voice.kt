package dev.blaise.leonis.mochi.sheet

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.speech.tts.TextToSpeech
import java.util.Locale

/**
 * Hold to talk: the system recogniser streams partial text while the finger is down; releasing
 * sends the final text. Errors come back in Mochi's words.
 */
class VoiceIn(
    private val context: Context,
    private val onLevel: (Float) -> Unit,
    private val onPartial: (String) -> Unit,
    private val onFinal: (String) -> Unit,
    private val onError: (String) -> Unit,
    /** Nothing was said (talk mode ends on this). */
    private val onSilence: () -> Unit = {},
) {
    private var recognizer: SpeechRecognizer? = null
    private var lastLevelMs = 0L

    /**
     * A recogniser that is not our own stub: once Spectre is the Digital assistant, Android makes
     * MochiRecognitionService the default, and asking it would only get "busy" back. Prefer the
     * on-device recogniser (Android 12+), then any other installed one.
     */
    private fun recogniser(): SpeechRecognizer? = Recognisers.create(context)

    val available: Boolean get() = Recognisers.other(context) != null || SpeechRecognizer.isOnDeviceRecognitionAvailable(context)

    fun start() {
        stop()
        val r = recogniser()
        if (r == null || !available) { onError("This phone has no speech recogniser Mochi can use."); return }
        recognizer = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {}
            override fun onBeginningOfSpeech() {}
            // At most 15 level updates a second (the recogniser sends many more).
            override fun onRmsChanged(rmsdB: Float) {
                val now = android.os.SystemClock.uptimeMillis()
                if (now - lastLevelMs < 66) return
                lastLevelMs = now
                onLevel(((rmsdB + 2f) / 12f).coerceIn(0f, 1f))
            }
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() { onLevel(0f) }
            override fun onError(error: Int) {
                onLevel(0f)
                // Nothing said: one callback only, so the caller's message is not overwritten.
                if (error == SpeechRecognizer.ERROR_NO_MATCH || error == SpeechRecognizer.ERROR_SPEECH_TIMEOUT) { onSilence(); return }
                onError(when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "I didn't catch that. Hold and try again."
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Mochi needs the microphone permission to listen."
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Listening needs a connection right now."
                    SpeechRecognizer.ERROR_RECOGNIZER_BUSY -> "The recogniser is busy; one moment."
                    SpeechRecognizer.ERROR_LANGUAGE_NOT_SUPPORTED, SpeechRecognizer.ERROR_LANGUAGE_UNAVAILABLE -> "The phone's speech recogniser hasn't got this language yet."
                    else -> "Listening didn't work ($error)."
                })
            }
            override fun onResults(results: Bundle?) { onLevel(0f); results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let(onFinal) }
            override fun onPartialResults(partialResults: Bundle?) { partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull()?.let(onPartial) }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        r.startListening(Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
            putExtra(RecognizerIntent.EXTRA_CALLING_PACKAGE, context.packageName)
        })
    }

    /** The finger lifted: let the recogniser finish the last words and deliver onResults. */
    fun finish() { recognizer?.stopListening() }

    fun stop() { recognizer?.let { runCatching { it.cancel(); it.destroy() } }; recognizer = null }
}

/**
 * The phone's real speech recognisers, never Spectre's own: once Spectre is the Digital assistant,
 * Android makes Spectre's RecognitionService the default, and that one only relays to these.
 * Google's recogniser first (it has the languages), then any other installed one, then on-device.
 */
object Recognisers {
    private const val GOOGLE = "com.google.android.googlequicksearchbox"
    private const val GOOGLE_TTS = "com.google.android.tts"

    fun other(context: Context): ComponentName? {
        val all = context.packageManager.queryIntentServices(Intent(RecognitionService.SERVICE_INTERFACE), 0)
            .map { ComponentName(it.serviceInfo.packageName, it.serviceInfo.name) }
            .filter { it.packageName != context.packageName }
        return all.firstOrNull { it.packageName == GOOGLE } ?: all.firstOrNull { it.packageName == GOOGLE_TTS } ?: all.firstOrNull()
    }

    fun create(context: Context): SpeechRecognizer? {
        other(context)?.let { return SpeechRecognizer.createSpeechRecognizer(context, it) }
        return if (SpeechRecognizer.isOnDeviceRecognitionAvailable(context)) SpeechRecognizer.createOnDeviceSpeechRecognizer(context) else null
    }
}

/** Mochi's voice out, only when the user turned it on in the Phone tab. */
/**
 * Mochi's spoken answers, with Google's voice when "Speech Recognition and Synthesis from Google" is
 * installed (instead of the phone's default engine, Samsung's on the A05), a natural British voice
 * chosen offline-first, and [mouth] moving while it talks so Mochi's lips follow its words.
 */
class VoiceOut(context: Context, private val enabled: () -> Boolean) {
    private var ready = false
    private lateinit var tts: TextToSpeech
    private val main = android.os.Handler(android.os.Looper.getMainLooper())
    val mouth = kotlinx.coroutines.flow.MutableStateFlow(0f)
    val speaking = kotlinx.coroutines.flow.MutableStateFlow(false)
    /** Called once an utterance finishes (talk mode listens again). */
    @Volatile var onDone: (() -> Unit)? = null
    private var flapOpen = false
    @Volatile private var dead = false
    /** Only the utterance spoken last may end the wait (an interrupted earlier one reports too). */
    @Volatile private var currentId = ""
    private var seq = 0
    private val flap = object : Runnable {
        override fun run() {
            if (dead || !speaking.value) { mouth.value = 0f; return }
            flapOpen = !flapOpen
            mouth.value = if (flapOpen) 0.55f + Math.random().toFloat() * 0.45f else 0.12f
            main.postDelayed(this, if (flapOpen) 120L else 90L)
        }
    }

    init {
        val app = context.applicationContext
        // Google's engine when it is installed and visible (manifest <queries> TTS_SERVICE), else the default.
        val google = app.packageManager.queryIntentServices(android.content.Intent(TextToSpeech.Engine.INTENT_ACTION_TTS_SERVICE), 0)
            .firstOrNull { it.serviceInfo.packageName == GOOGLE_TTS }?.serviceInfo?.packageName
        tts = TextToSpeech(app, { status ->
            ready = status == TextToSpeech.SUCCESS
            if (ready) runCatching {
                tts.setLanguage(Locale.UK)
                tts.voices?.filter { it.locale.language == "en" && it.locale.country == "GB" && !it.features.contains("notInstalled") }
                    ?.sortedWith(compareBy<android.speech.tts.Voice> { it.isNetworkConnectionRequired }.thenByDescending { it.quality })
                    ?.firstOrNull()?.let { tts.voice = it }
                tts.setOnUtteranceProgressListener(object : android.speech.tts.UtteranceProgressListener() {
                    override fun onStart(id: String?) { main.post { if (dead) return@post; speaking.value = true; main.removeCallbacks(flap); main.post(flap) } }
                    // Interrupted (a new answer, audio focus): counts as finished.
                    override fun onStop(id: String?, interrupted: Boolean) { if (id == currentId) finished() }
                    override fun onDone(id: String?) { if (id == currentId) finished() }
                    @Deprecated("Deprecated in Java") override fun onError(id: String?) { if (id == currentId) finished() }
                    override fun onError(id: String?, code: Int) { if (id == currentId) finished() }
                })
            }
        }, google)
    }

    private fun finished() { main.post { speaking.value = false; mouth.value = 0f; main.removeCallbacks(flap); if (!dead) onDone?.invoke() } }

    /** Speaks [text]; [force] speaks even with spoken answers switched off (talk mode). False when it could not. */
    fun speak(text: String, force: Boolean = false): Boolean {
        if ((!enabled() && !force) || !ready || text.isBlank()) return false
        val id = "mochi-${++seq}"
        currentId = id
        return tts.speak(text.take(600), TextToSpeech.QUEUE_FLUSH, null, id) == TextToSpeech.SUCCESS
    }

    fun stop() { runCatching { tts.stop() }; finished() }

    fun shutdown() { dead = true; onDone = null; speaking.value = false; mouth.value = 0f; main.removeCallbacks(flap); runCatching { tts.stop(); tts.shutdown() } }

    private companion object { const val GOOGLE_TTS = "com.google.android.tts" }
}
