package com.ghostprime.connector

import android.Manifest
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.SpeechRecognizer
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.widget.doAfterTextChanged

// The "Control laptop" tab: shows the chat the Ghost-Prime window mirrors, sends tasks typed,
// dictated or picked from the quick chips, and answers "Are you sure?" cards. The chat scrolls in the
// backdrop, everything else floats over it as glass (activity_main.xml). Runs its two pollers
// only while the activity is in front (start/stop from onResume/onPause).
class ControlPanel(private val act: AppCompatActivity, root: View) {
    private val ui = Handler(Looper.getMainLooper())
    private val ctx = act.applicationContext
    private val pane: Pane = root.findViewById(R.id.controlPane)
    private val note: GlassFrame = root.findViewById(R.id.controlNote)
    private val banner: TextView = root.findViewById(R.id.controlBanner)
    private val scroll: Page = root.findViewById(R.id.chatScroll)
    private val list: LinearLayout = root.findViewById(R.id.chatList)
    private val empty: TextView = root.findViewById(R.id.chatEmpty)
    private val confirmList: LinearLayout = root.findViewById(R.id.confirmList)
    private val input: EditText = root.findViewById(R.id.taskInput)
    private val send: ImageButton = root.findViewById(R.id.send)
    private val mic: ImageButton = root.findViewById(R.id.mic)
    private val chips: LinearLayout = root.findViewById(R.id.chips)

    // Bumped on every start/stop so a reply from an older poller thread is dropped.
    @Volatile
    private var generation = 0
    private var seq = -1
    private var mirroring = true
    private var chatError = ""
    /** The laptop's questions that are shown, and which of them it is being told the answer to. */
    private val asks = ArrayList<Ask>()
    private val answering = HashSet<Int>()
    /** How many answers the laptop has taken. */
    @Volatile
    private var taken = 0
    private var recognizer: SpeechRecognizer? = null
    private var listening = false
    private var sending = false
    private var warned = false

    /** Called with the number of waiting confirmation cards, for the tab badge. */
    var onConfirmCount: (Int) -> Unit = {}

    companion object {
        const val REQ_MIC = 7003
        private val QUICK = listOf(
            "What's on my screen?",
            "Open YouTube",
            "Lock the laptop",
            "Mute the volume",
            "What's the weather today?",
            "Take a screenshot"
        )
    }

    init {
        send.setOnClickListener { sendTask(input.text.toString()) }
        input.setOnEditorActionListener { _, id, _ ->
            if (id == EditorInfo.IME_ACTION_SEND) {
                sendTask(input.text.toString()); true
            } else false
        }
        mic.setOnClickListener { toggleMic() }
        input.doAfterTextChanged { renderSend() }
        renderSend()
        for (q in QUICK) {
            // Quick actions as kit chips (.gp-chip), in a tray of glass.
            val chip = TextView(act, null, 0, R.style.Glass_Chip).apply {
                text = q
                isClickable = true
                isFocusable = true
                setOnClickListener { sendTask(q) }
            }
            chips.addView(chip, LinearLayout.LayoutParams(-2, -2).apply { marginEnd = if (q == QUICK.last()) 0 else px(6) })
        }
        Gp.alive(pane)
    }

    private fun px(v: Int) = Gp.px(act, v)
    /** With nothing to send it sinks into the glass. */
    private fun renderSend() { send.isEnabled = !sending && input.text.isNotBlank() }

    fun start() {
        val g = ++generation
        Thread { chatLoop(g) }.apply { isDaemon = true; start() }
        Thread { confirmLoop(g) }.apply { isDaemon = true; start() }
    }

    fun stop() {
        generation++
        stopMic()
    }

    fun destroy() {
        stop()
        recognizer?.destroy()
        recognizer = null
        asks.forEach { it.ring.stop() }
    }

    // --- chat -----------------------------------------------------------------------------------

    private fun chatLoop(g: Int) {
        var since = -1 // a fresh start always fetches the current transcript first
        while (g == generation) {
            if (Prefs.host(ctx).isBlank()) {
                post(g) { chatError = "Pair with your laptop on the Connection tab first."; renderBanner() }
                nap(1500)
                continue
            }
            try {
                val state = LaptopApi.chat(ctx, since)
                since = state.seq
                post(g) {
                    chatError = ""
                    mirroring = state.mirroring
                    if (state.seq != seq) {
                        seq = state.seq
                        renderChat(state.messages)
                    }
                    renderBanner()
                }
            } catch (e: Exception) {
                val why = (e as? LaptopApi.HttpError)?.message ?: "Can't reach the laptop at ${Prefs.host(ctx)}: ${e.message ?: "no answer"}"
                post(g) { chatError = why; renderBanner() }
                nap(2500)
            }
        }
    }

    private fun renderBanner() {
        when {
            pane.urgent -> hideBanner() // the question first
            chatError.isNotEmpty() -> showBanner(chatError, R.color.gp_danger)
            !mirroring -> showBanner(
                "Mirror is off in Ghost-Prime, so replies don't show here. Tasks you send still run. Turn the mirror button on in the app to see them.",
                R.color.gp_warn
            )
            else -> hideBanner()
        }
    }

    private fun hideBanner() {
        if (!warned) return
        warned = false
        pane.leaving = true
        Glass.swell(note, false)
    }

    private fun showBanner(text: String, colour: Int) {
        if (banner.text.toString() != text) banner.text = text
        note.glass.tint(Gp.light(act, colour))
        if (warned) return
        warned = true
        pane.leaving = false
        Glass.swell(note, true)
    }

    // Reconcile instead of rebuilding: a streaming reply only updates its own bubble's text.
    private fun renderChat(messages: List<LaptopApi.ChatMessage>) {
        val follows = scroll.atEnd(160) || list.childCount == 1 // a chat opens at its last message
        val more = list.childCount > 1 && scroll.isShown // to a chat you are looking at, and not the whole of it at once
        empty.visibility = if (messages.isEmpty()) View.VISIBLE else View.GONE
        // Child 0 is the empty-state text; bubbles follow it.
        for ((i, m) in messages.withIndex()) {
            val idx = i + 1
            val kind = kindOf(m.role)
            val existing = if (idx < list.childCount) list.getChildAt(idx) else null
            if (existing != null && existing.tag == kind) {
                setText(existing, kind, m.content)
            } else {
                val fresh = buildBubble(kind)
                setText(fresh, kind, m.content)
                if (existing != null) list.removeViewAt(idx)
                list.addView(fresh, idx)
                if (existing == null && more) Motion.enter(fresh)
            }
        }
        while (list.childCount > messages.size + 1) list.removeViewAt(list.childCount - 1)
        if (follows) scroll.toEnd()
    }

    private fun kindOf(role: String) = when (role) {
        "user" -> "user"
        "system" -> "step"
        else -> "assistant"
    }

    private fun buildBubble(kind: String): View {
        val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        lp.topMargin = px(12)
        val v: View = if (kind == "step") {
            // Tool steps and app notes from the laptop: one quiet line in a well, not a bubble.
            lp.width = LinearLayout.LayoutParams.MATCH_PARENT
            TextView(act, null, 0, R.style.Glass_Small).apply {
                textSize = 12.5f
                maxLines = 3
                ellipsize = TextUtils.TruncateAt.END
                background = GlassDrawable(act, Gp.dp(act, 14f), GlassBody.WELL)
                setPadding(px(14), px(7), px(14), px(8))
            }
        } else {
            // You: a crimson drop (.gp-msg-user). Ghost-Prime: plain text under a
            // byline with the mark (.gp-msg-agent / .gp-by).
            LinearLayout(act).apply {
                orientation = LinearLayout.VERTICAL
                if (kind == "user") {
                    background = ContextCompat.getDrawable(act, R.drawable.bg_bubble_user)
                    setPadding(px(16), px(9), px(16), px(11))
                }
                addView(TextView(act, null, 0, R.style.Glass_Small).apply {
                    textSize = 11.5f
                    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                    text = if (kind == "user") "You" else "Ghost-Prime on the laptop"
                    if (kind != "user") {
                        val d = ContextCompat.getDrawable(act, R.drawable.ic_ghost)!!.mutate()
                        d.setBounds(0, 0, px(14), px(14))
                        setCompoundDrawablesRelative(d, null, null, null)
                        compoundDrawablePadding = px(6)
                    }
                })
                addView(TextView(act, null, 0, R.style.Ghost_Body).apply {
                    setTextIsSelectable(true)
                    setPadding(0, px(if (kind == "user") 2 else 5), 0, 0)
                })
            }
        }
        lp.gravity = if (kind == "user") Gravity.END else Gravity.START
        if (kind != "step") {
            val maxW = (minOf(act.resources.displayMetrics.widthPixels, px(680)) * 0.84).toInt() - if (kind == "user") px(32) else 0
            v.minimumWidth = 0
            (v as LinearLayout).getChildAt(1).let { (it as TextView).maxWidth = maxW }
        }
        v.layoutParams = lp
        v.tag = kind
        return v
    }

    private fun setText(v: View, kind: String, content: String) {
        val text = Laptop.plain(content)
        val tv = if (kind == "step") v as TextView else (v as LinearLayout).getChildAt(1) as TextView
        if (tv.text.toString() != text) tv.text = text
    }

    // --- sending ----------------------------------------------------------------------------------

    private fun sendTask(raw: String) {
        val prompt = raw.trim()
        if (prompt.isEmpty()) return
        if (Prefs.host(ctx).isBlank()) {
            Toast.makeText(act, "Pair with your laptop on the Connection tab first", Toast.LENGTH_LONG).show()
            return
        }
        sending = true
        renderSend()
        Thread {
            val err = try {
                LaptopApi.sendTask(ctx, prompt); null
            } catch (e: Exception) {
                (e as? LaptopApi.HttpError)?.message ?: "Can't reach the laptop: ${e.message ?: "no answer"}"
            }
            ui.post {
                sending = false
                renderSend()
                if (err == null) {
                    if (input.text.toString().trim() == prompt) input.setText("")
                    val note = if (mirroring) "Sent to the laptop" else "Sent. Turn the mirror on in Ghost-Prime to see the reply here."
                    Toast.makeText(act, note, Toast.LENGTH_SHORT).show()
                } else {
                    Toast.makeText(act, "Not sent: $err", Toast.LENGTH_LONG).show()
                }
            }
        }.start()
    }

    // --- "Are you sure?" ----------------------------------------------------------------------------

    private fun confirmLoop(g: Int) {
        while (g == generation) {
            if (Prefs.host(ctx).isNotBlank()) {
                val before = taken
                // An older laptop app has no /confirm (404) and a dropped link is already shown
                // by the chat banner: either way just show no cards.
                val pending = try { LaptopApi.confirms(ctx) } catch (_: Exception) { emptyList() }
                // A list that was asked for before the last answer may still hold that question, and would bring its card back.
                post(g) { if (before == taken) renderConfirms(pending) }
            }
            nap(2000)
        }
    }

    /** One question on its card of glass: light runs around it until it is answered (it stands still when animations are off). */
    private inner class Ask(val ask: LaptopApi.Confirm) {
        val card: View = act.layoutInflater.inflate(R.layout.item_confirm, confirmList, false)
        val ring = GlowRing(act, Gp.dp(act, 26f)).also { card.foreground = it; it.start() }
        val yes: Button = card.findViewById(R.id.confirmYes)
        val no: Button = card.findViewById(R.id.confirmNo)

        init {
            card.findViewById<TextView>(R.id.confirmTitle).text = ask.title
            card.findViewById<TextView>(R.id.confirmDetail).apply {
                text = ask.detail
                visibility = if (ask.detail.isBlank()) View.GONE else View.VISIBLE
            }
            Gp.lead(yes, R.drawable.ic_done, 16)
            yes.setOnClickListener { answer(ask.id, true) }
            no.setOnClickListener { answer(ask.id, false) }
            Gp.alive(card)
            confirmList.addView(card)
            Motion.cardIn(card)
        }

        /** It shrinks away, and leaves its place when it is gone. */
        fun drop() {
            ring.stop()
            Glass.swell(card, false, .5f, 1f)
            ui.postDelayed({
                confirmList.removeView(card)
                if (asks.isEmpty()) { confirmList.visibility = View.GONE; pane.asking = false; renderBanner() }
            }, if (Motion.on()) 200 else 0)
        }
    }

    // Cards that stay are left alone: their light runs on, and a finger on one of their buttons doesn't lose it.
    private fun renderConfirms(pending: List<LaptopApi.Confirm>) {
        if (act.isDestroyed) return // the laptop's reply to an answer can arrive after this screen was replaced
        onConfirmCount(pending.size)
        answering.retainAll(pending.map { it.id }.toSet())
        val gone = asks.filter { it.ask !in pending }
        asks.removeAll(gone)
        gone.forEach { it.drop() }
        if (pending.isNotEmpty()) { confirmList.visibility = View.VISIBLE; pane.asking = true }
        for (c in pending) {
            val a = asks.find { it.ask == c } ?: Ask(c).also { asks += it }
            a.yes.isEnabled = c.id !in answering
            a.no.isEnabled = a.yes.isEnabled
        }
        renderBanner()
    }

    private fun answer(id: Int, accepted: Boolean) {
        answering.add(id)
        renderConfirms(asks.map { it.ask })
        Thread {
            val err = try {
                LaptopApi.answer(ctx, id, accepted); null
            } catch (e: LaptopApi.HttpError) {
                if (e.code == 404) "That question already closed on the laptop" else e.message
            } catch (e: Exception) {
                "Can't reach the laptop: ${e.message ?: "no answer"}"
            }
            ui.post {
                if (err == null) {
                    taken++
                    Toast.makeText(act, if (accepted) "Confirmed: the laptop goes ahead" else "Cancelled: nothing was done", Toast.LENGTH_SHORT).show()
                    renderConfirms(asks.map { it.ask }.filter { it.id != id })
                } else {
                    answering.remove(id)
                    Toast.makeText(act, err, Toast.LENGTH_LONG).show()
                    renderConfirms(asks.map { it.ask }) // its buttons work again
                }
            }
        }.start()
    }

    // --- voice: Android's own free speech recogniser -------------------------------------------------

    private fun toggleMic() {
        if (listening) {
            stopMic(); return
        }
        if (!SpeechRecognizer.isRecognitionAvailable(act)) {
            Toast.makeText(act, "This phone has no speech recogniser (install or enable Google speech services)", Toast.LENGTH_LONG).show()
            return
        }
        if (ContextCompat.checkSelfPermission(act, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            ActivityCompat.requestPermissions(act, arrayOf(Manifest.permission.RECORD_AUDIO), REQ_MIC)
            return
        }
        val r = recognizer ?: SpeechRecognizer.createSpeechRecognizer(act).also { recognizer = it }
        r.setRecognitionListener(object : RecognitionListener {
            override fun onReadyForSpeech(params: Bundle?) {
                input.hint = "Listening…"
            }
            override fun onBeginningOfSpeech() {}
            override fun onRmsChanged(rmsdB: Float) {}
            override fun onBufferReceived(buffer: ByteArray?) {}
            override fun onEndOfSpeech() {}
            override fun onError(error: Int) {
                setListening(false)
                val why = when (error) {
                    SpeechRecognizer.ERROR_NO_MATCH, SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "Didn't catch that, try again"
                    SpeechRecognizer.ERROR_NETWORK, SpeechRecognizer.ERROR_NETWORK_TIMEOUT -> "Speech needs the internet on this phone"
                    SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Microphone permission is off"
                    else -> Spoken.problem(act, error) ?: "Speech stopped (code $error)"
                }
                Toast.makeText(act, why, if (why.length > 60) Toast.LENGTH_LONG else Toast.LENGTH_SHORT).show()
            }
            override fun onResults(results: Bundle?) {
                setListening(false)
                val text = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                if (text.isNotBlank()) {
                    // Put it in the box rather than sending blind: a misheard task is one tap from fixed.
                    input.setText(text)
                    input.setSelection(text.length)
                }
            }
            override fun onPartialResults(partialResults: Bundle?) {
                val text = partialResults?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)?.firstOrNull().orEmpty()
                if (text.isNotBlank()) input.setText(text)
            }
            override fun onEvent(eventType: Int, params: Bundle?) {}
        })
        setListening(true)
        r.startListening(Spoken.ask(act))
    }

    fun onMicPermission(granted: Boolean) {
        if (granted) toggleMic()
        else Toast.makeText(act, "Allow the microphone to speak tasks", Toast.LENGTH_LONG).show()
    }

    private fun stopMic() {
        if (listening) recognizer?.stopListening()
        setListening(false)
    }

    private fun setListening(on: Boolean) {
        listening = on
        if (on) WakeService.hold(this) else WakeService.release(this) // one mic
        mic.setBackgroundResource(if (on) R.drawable.glass_primary else R.drawable.glass_button)
        mic.imageTintList = ColorStateList.valueOf(ContextCompat.getColor(act, if (on) R.color.gp_text_on_accent else R.color.gp_text_1))
        mic.contentDescription = if (on) "Stop listening" else "Speak a task"
        input.hint = if (on) "Listening…" else "Ask the laptop to do something"
        input.requestLayout() // or the box stays as high as the longer hint
    }

    // --- helpers ----------------------------------------------------------------------------------

    private fun post(g: Int, block: () -> Unit) {
        ui.post { if (g == generation) block() }
    }

    private fun nap(ms: Long) {
        try {
            Thread.sleep(ms)
        } catch (_: InterruptedException) {
        }
    }
}
