package dev.blaise.leonis.mochi.assist

import android.app.assist.AssistStructure
import android.content.Intent
import android.graphics.Bitmap
import android.os.Bundle
import android.service.voice.VoiceInteractionService
import android.service.voice.VoiceInteractionSession
import android.service.voice.VoiceInteractionSessionService
import android.speech.RecognitionListener
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import dev.blaise.leonis.mochi.sheet.Recognisers
import android.util.Base64
import android.util.Log
import dev.blaise.leonis.mochi.sheet.AssistHolder
import dev.blaise.leonis.mochi.sheet.MochiSheetActivity
import dev.blaise.leonis.remote.scaledSize
import java.io.ByteArrayOutputStream

/**
 * Spectre as the phone's Digital assistant app (design §4): the corner swipe or home long-press
 * summons Mochi's sheet. The three services are what Android needs to list the app in
 * Settings → Apps → Default apps → Digital assistant app; the session itself only captures what is
 * on screen and opens the sheet.
 */
class MochiInteractionService : VoiceInteractionService() {
    override fun onReady() { super.onReady(); Log.i(TAG, "mochi: assistant service ready") }
    private companion object { const val TAG = "Mochi" }
}

class MochiSessionService : VoiceInteractionSessionService() {
    override fun onNewSession(args: Bundle?): VoiceInteractionSession = MochiSession(this)
}

class MochiSession(private val service: MochiSessionService) : VoiceInteractionSession(service) {
    private var screenText: String? = null
    private var screenshot: String? = null

    override fun onPrepareShow(args: Bundle?, showFlags: Int) {
        super.onPrepareShow(args, showFlags)
        setUiEnabled(false) // the sheet is an activity; no session window
    }

    override fun onShow(args: Bundle?, showFlags: Int) {
        super.onShow(args, showFlags)
        // onHandleAssist/onHandleScreenshot arrive right after onShow; give them a moment, then open the sheet.
        android.os.Handler(android.os.Looper.getMainLooper()).postDelayed({
            AssistHolder.put(screenshot, screenText)
            runCatching { startAssistantActivity(MochiSheetActivity.intent(service, fromAssist = true)) }
                .onFailure { Log.w(TAG, "mochi: could not open the sheet from the assistant gesture (${it.javaClass.simpleName})") }
            hide()
        }, 250)
    }

    override fun onHandleAssist(state: AssistState) {
        super.onHandleAssist(state)
        screenText = state.assistStructure?.let(::textOf)?.take(MAX_TEXT)
    }

    @Deprecated("Deprecated in Java")
    override fun onHandleScreenshot(screenshot: Bitmap?) {
        super.onHandleScreenshot(screenshot)
        this.screenshot = screenshot?.let { bmp ->
            val (w, h) = scaledSize(bmp.width, bmp.height, 1024)
            val scaled = if (w == bmp.width) bmp else Bitmap.createScaledBitmap(bmp, w, h, true)
            ByteArrayOutputStream().use { out -> scaled.compress(Bitmap.CompressFormat.JPEG, 70, out); Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP) }
        }
    }

    /** The visible text of every window, top to bottom, one line per node. */
    private fun textOf(s: AssistStructure): String {
        val sb = StringBuilder()
        fun walk(n: AssistStructure.ViewNode, depth: Int) {
            if (n.visibility != android.view.View.VISIBLE) return
            val t = (n.text?.toString() ?: n.contentDescription?.toString())?.trim()
            if (!t.isNullOrEmpty()) sb.append(t.take(120)).append('\n')
            for (i in 0 until n.childCount) walk(n.getChildAt(i), depth + 1)
        }
        for (i in 0 until s.windowNodeCount) s.getWindowNodeAt(i).rootViewNode?.let { walk(it, 0) }
        return sb.toString().trim()
    }

    private companion object { const val TAG = "Mochi"; const val MAX_TEXT = 2000 }
}

/**
 * Android requires a RecognitionService next to the interaction service, and makes it the phone's
 * default recogniser once Spectre is the assistant (review I4). So it must not break voice typing
 * in other apps: it relays every request to the phone's real recogniser and passes the answers back.
 */
class MochiRecognitionService : RecognitionService() {
    private var inner: SpeechRecognizer? = null

    override fun onStartListening(recognizerIntent: Intent?, listener: Callback?) {
        val cb = listener ?: return
        inner?.let { runCatching { it.destroy() } }
        val r = Recognisers.create(this) ?: run { runCatching { cb.error(SpeechRecognizer.ERROR_RECOGNIZER_BUSY) }; return }
        inner = r
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) { runCatching { cb.readyForSpeech(params ?: Bundle()) } }
            override fun onBeginningOfSpeech() { runCatching { cb.beginningOfSpeech() } }
            override fun onRmsChanged(rmsdB: Float) { runCatching { cb.rmsChanged(rmsdB) } }
            override fun onBufferReceived(buffer: ByteArray?) { buffer?.let { runCatching { cb.bufferReceived(it) } } }
            override fun onEndOfSpeech() { runCatching { cb.endOfSpeech() } }
            override fun onError(error: Int) { runCatching { cb.error(error) } }
            override fun onResults(results: Bundle?) { runCatching { cb.results(results ?: Bundle()) } }
            override fun onPartialResults(partialResults: Bundle?) { runCatching { cb.partialResults(partialResults ?: Bundle()) } }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        r.startListening(recognizerIntent ?: Intent(android.speech.RecognizerIntent.ACTION_RECOGNIZE_SPEECH))
    }

    override fun onStopListening(listener: Callback?) { inner?.stopListening() }
    override fun onCancel(listener: Callback?) { inner?.cancel() }
    override fun onDestroy() { inner?.let { runCatching { it.destroy() } }; inner = null; super.onDestroy() }
}
