package com.ghostprime.connector

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Typeface
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import android.text.TextUtils
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat

// The "Control laptop" tab: shows the chat the Ghost-Prime window mirrors, sends tasks typed,
// dictated or picked from the quick chips, and answers "Are you sure?" cards. Runs its two pollers
// only while the activity is in front (start/stop from onResume/onPause).
class ControlPanel(private val act: AppCompatActivity, private val root: View) {
    private val ui = Handler(Looper.getMainLooper())
    private val ctx = act.applicationContext
    private val banner: TextView = root.findViewById(R.id.controlBanner)
    private val scroll: ScrollView = root.findViewById(R.id.chatScroll)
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
    private var shownConfirms: List<LaptopApi.Confirm> = emptyList()
    private val answering = HashSet<Int>()
    private var previous: Set<Int> = emptySet()
    private val rings = ArrayList<GlowRing>()
    private var recognizer: SpeechRecognizer? = null
    private var listening = false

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
        val dp = act.resources.displayMetrics.density
        for (q in QUICK) {
            // Quick actions as kit chips (.gp-chip): glass pill, press scale.
            val chip = TextView(act, null, 0, R.style.Ghost_Chip).apply {
                text = q
                minHeight = (44 * dp).toInt()
                isClickable = true
                isFocusable = true
                setOnClickListener { sendTask(q) }
            }
            val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
            lp.marginEnd = (8 * dp).toInt()
            chips.addView(chip, lp)
        }
    }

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
            chatError.isNotEmpty() -> showBanner(chatError, R.drawable.bg_note_err)
            !mirroring -> showBanner(
                "Mirror is off in Ghost-Prime, so replies don't show here. Tasks you send still run. Turn the mirror button on in the app to see them.",
                R.drawable.bg_note_warn
            )
            else -> banner.visibility = View.GONE
        }
    }

    private fun showBanner(text: String, bg: Int) {
        banner.text = text
        banner.background = ContextCompat.getDrawable(act, bg)
        banner.visibility = View.VISIBLE
    }

    // Reconcile instead of rebuilding: a streaming reply only updates its own bubble's text.
    private fun renderChat(messages: List<LaptopApi.ChatMessage>) {
        val nearBottom = scroll.getChildAt(0).bottom - (scroll.height + scroll.scrollY) < 160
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
            }
        }
        while (list.childCount > messages.size + 1) list.removeViewAt(list.childCount - 1)
        if (nearBottom) scroll.post { scroll.fullScroll(View.FOCUS_DOWN) }
    }

    private fun kindOf(role: String) = when (role) {
        "user" -> "user"
        "system" -> "step"
        else -> "assistant"
    }

    private fun buildBubble(kind: String): View {
        val dp = act.resources.displayMetrics.density
        val lp = LinearLayout.LayoutParams(LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT)
        lp.topMargin = (10 * dp).toInt()
        val v: View = if (kind == "step") {
            // Tool steps and app notes from the laptop: one quiet line in a step row, not a bubble.
            lp.width = LinearLayout.LayoutParams.MATCH_PARENT
            TextView(act, null, 0, R.style.Ghost_Small).apply {
                textSize = 12.5f
                maxLines = 3
                ellipsize = TextUtils.TruncateAt.END
                background = ContextCompat.getDrawable(act, R.drawable.bg_step_run)
                setPadding((10 * dp).toInt(), (6 * dp).toInt(), (10 * dp).toInt(), (6 * dp).toInt())
            }
        } else {
            // You: crimson-tinted glass bubble (.gp-msg-user). Ghost-Prime: plain text under a
            // byline with the mark (.gp-msg-agent / .gp-by).
            LinearLayout(act).apply {
                orientation = LinearLayout.VERTICAL
                if (kind == "user") {
                    background = ContextCompat.getDrawable(act, R.drawable.bg_bubble_user)
                    setPadding((14 * dp).toInt(), (9 * dp).toInt(), (14 * dp).toInt(), (11 * dp).toInt())
                }
                addView(TextView(act, null, 0, R.style.Ghost_Small).apply {
                    textSize = 11.5f
                    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                    text = if (kind == "user") "You" else "Ghost-Prime on the laptop"
                    if (kind == "user") setTextColor(ContextCompat.getColor(act, R.color.gp_accent_ink))
                    else {
                        val d = ContextCompat.getDrawable(act, R.drawable.ic_ghost)!!.mutate()
                        d.setBounds(0, 0, (14 * dp).toInt(), (14 * dp).toInt())
                        setCompoundDrawablesRelative(d, null, null, null)
                        compoundDrawablePadding = (6 * dp).toInt()
                    }
                })
                addView(TextView(act, null, 0, R.style.Ghost_Body).apply {
                    setTextIsSelectable(true)
                    setPadding(0, (5 * dp).toInt(), 0, 0)
                })
            }
        }
        lp.gravity = if (kind == "user") Gravity.END else Gravity.START
        if (kind != "step") {
            val maxW = (act.resources.displayMetrics.widthPixels * 0.84).toInt()
            v.minimumWidth = 0
            (v as LinearLayout).getChildAt(1).let { (it as TextView).maxWidth = maxW }
        }
        v.layoutParams = lp
        v.tag = kind
        return v
    }

    private fun setText(v: View, kind: String, content: String) {
        val text = plain(content)
        val tv = if (kind == "step") v as TextView else (v as LinearLayout).getChildAt(1) as TextView
        if (tv.text.toString() != text) tv.text = text
    }

    // The mirror carries the desktop's markdown; strip the marks that would read as noise here.
    private fun plain(s: String) = s
        .replace(Regex("```[a-zA-Z0-9]*\\n?"), "")
        .replace("**", "")
        .replace("`", "")
        .replace(Regex("(?m)^#{1,6}\\s+"), "")
        .trim()

    // --- sending ----------------------------------------------------------------------------------

    private fun sendTask(raw: String) {
        val prompt = raw.trim()
        if (prompt.isEmpty()) return
        if (Prefs.host(ctx).isBlank()) {
            Toast.makeText(act, "Pair with your laptop on the Connection tab first", Toast.LENGTH_LONG).show()
            return
        }
        send.isEnabled = false
        Thread {
            val err = try {
                LaptopApi.sendTask(ctx, prompt); null
            } catch (e: Exception) {
                (e as? LaptopApi.HttpError)?.message ?: "Can't reach the laptop: ${e.message ?: "no answer"}"
            }
            ui.post {
                send.isEnabled = true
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
                try {
                    val pending = LaptopApi.confirms(ctx)
                    post(g) { renderConfirms(pending) }
                } catch (_: Exception) {
                    // An older laptop app has no /confirm (404) and a dropped link is already shown
                    // by the chat banner: either way just show no cards.
                    post(g) { renderConfirms(emptyList()) }
                }
            }
            nap(2000)
        }
    }

    private fun renderConfirms(pending: List<LaptopApi.Confirm>) {
        onConfirmCount(pending.size)
        if (pending == shownConfirms) return
        shownConfirms = pending
        answering.retainAll(pending.map { it.id }.toSet())
        rings.forEach { it.stop() }
        rings.clear()
        confirmList.removeAllViews()
        confirmList.visibility = if (pending.isEmpty()) View.GONE else View.VISIBLE
        val dp = act.resources.displayMetrics.density
        val before = previous
        previous = pending.map { it.id }.toSet()
        for (c in pending) {
            val card = act.layoutInflater.inflate(R.layout.item_confirm, confirmList, false)
            // Moving crimson ring + spring entrance for a newly arrived card (static outline when
            // animations are off).
            if (Motion.on()) GlowRing.approval(act, 24f).also { card.foreground = it; it.start(); rings.add(it) }
            if (c.id !in before) Motion.cardIn(card)
            card.findViewById<TextView>(R.id.confirmTitle).text = c.title
            card.findViewById<TextView>(R.id.confirmDetail).apply {
                text = c.detail
                visibility = if (c.detail.isBlank()) View.GONE else View.VISIBLE
            }
            val ok = card.findViewById<Button>(R.id.confirmYes)
            Gp.lead(ok, R.drawable.ic_done, 16)
            val no = card.findViewById<Button>(R.id.confirmNo)
            val busy = c.id in answering
            ok.isEnabled = !busy
            no.isEnabled = !busy
            ok.setOnClickListener { answer(c.id, true, ok, no) }
            no.setOnClickListener { answer(c.id, false, ok, no) }
            (card.layoutParams as LinearLayout.LayoutParams).bottomMargin = (8 * dp).toInt()
            confirmList.addView(card)
        }
    }

    private fun answer(id: Int, accepted: Boolean, ok: Button, no: Button) {
        answering.add(id)
        ok.isEnabled = false
        no.isEnabled = false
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
                    Toast.makeText(act, if (accepted) "Confirmed: the laptop goes ahead" else "Cancelled: nothing was done", Toast.LENGTH_SHORT).show()
                    renderConfirms(shownConfirms.filter { it.id != id })
                } else {
                    answering.remove(id)
                    Toast.makeText(act, err, Toast.LENGTH_LONG).show()
                    shownConfirms = emptyList() // force a redraw with the buttons enabled again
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
                    else -> "Speech stopped (code $error)"
                }
                Toast.makeText(act, why, Toast.LENGTH_SHORT).show()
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
        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH)
            .putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            .putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        setListening(true)
        r.startListening(intent)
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
        mic.background = ContextCompat.getDrawable(act, if (on) R.drawable.bg_mic_on else R.drawable.bg_mic)
        mic.setColorFilter(ContextCompat.getColor(act, if (on) R.color.gp_text_on_accent else R.color.gp_text_1))
        mic.contentDescription = if (on) "Stop listening" else "Speak a task"
        input.hint = if (on) "Listening…" else "Ask the laptop to do something"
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
