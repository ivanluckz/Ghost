Package com.ghostprime.connector

import android.animation.Animator
import android.graphics.Typeface
import android.graphics.drawable.AnimatedVectorDrawable
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

// The "Assistant" tab: the phone on its own. Chat with Gemini or Claude (the user's API key), and
// PhoneAgent does the task on this phone through the accessibility service. Built in code into the
// layout's assistantPane, styled after design/Phone.dc.html: the hello + suggestion cards, a run
// "island" with the live state, step lists, the approval sheet, the question card and the pill
// composer whose Send turns into Stop. Approvals and questions also raise a notification when
// another app is in front.
class AssistantPanel(private val act: AppCompatActivity, private val pane: FrameLayout) {
    private val ui = Handler(Looper.getMainLooper())
    private val ctx = act.applicationContext
    private fun px(v: Int) = Gp.px(act, v)
    private fun color(id: Int) = Gp.color(act, id)

    private val list = LinearLayout(act).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(px(20), px(4), px(20), px(16))
    }
    private val scroll = ScrollView(act).apply {
        addView(list)
        isVerticalScrollBarEnabled = false
        clipToPadding = false
    }
    private val input = EditText(act, null, 0, R.style.Ghost_Input_Bare)
    private val send = ImageButton(act)
    private val settings = LinearLayout(act, null, 0, R.style.Ghost_Card).apply { visibility = View.GONE }
    private val island = RunIsland()
    private val hello = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL }
    private val edge: View? = act.findViewById(R.id.energyEdge)
    private val edgeRing = GlowRing.edge(act)
    private val mark: ImageView? = act.findViewById(R.id.headMark)
    private var markFloat: Animator? = null

    @Volatile private var agent: PhoneAgent? = null
    @Volatile private var destroyed = false
    private var provider: Provider? = null // kept across messages: one conversation until "New"
    private var providerFor = ""
    var inFront = true // set by MainActivity

    // Live status for the header ("Ready · Gemini · model", "Working · step 3", "Waiting for you").
    var onStatus: () -> Unit = {}
    private var steps = 0
    private var waiting = false
    private var modeText = ""
    private var currentSteps: LinearLayout? = null
    private val providerSpin = Spinner(act)
    private val keyField = EditText(act, null, 0, R.style.Ghost_Input)
    private val modelField = EditText(act, null, 0, R.style.Ghost_Input)
    private val keyHint = Gp.text(act, R.style.Ghost_Small)

    private val providerSpin = Spinner(act)
    private val keyField = EditText(act, null, 0, R.style.Ghost_Input)
    private val modelField = EditText(act, null, 0, R.style.Ghost_Input)
    private val keyHint = Gp.text(act, R.style.Ghost_Small)

    init {
        val root = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL }
        root.addView(island.view, LinearLayout.LayoutParams(-1, -2).apply { setMargins(px(12), 0, px(12), px(6)) })
        root.addView(settings, LinearLayout.LayoutParams(-1, -2).apply { setMargins(px(16), 0, px(16), px(8)) })
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))

        // Composer (.ph-composer): one glass pill, field + round Send.
        val pill = LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_composer)
            minimumHeight = px(62)
            setPadding(px(20), px(8), px(8), px(8))
        }
        input.hint = "Ask Ghost-Prime…"
        input.imeOptions = EditorInfo.IME_ACTION_SEND
        input.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        input.setOnEditorActionListener { _, id, _ ->
            if (id == EditorInfo.IME_ACTION_SEND) {
                onSend()
                true
            } else {
                false
            }
        }
        input.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(s: Editable?) = renderSend()
        })
        send.stateListAnimator = android.animation.AnimatorInflater.loadStateListAnimator(act, R.animator.press)
        send.setOnClickListener { onSend() }
        send.scaleType = ImageView.ScaleType.FIT_CENTER
        send.setPadding(px(13), px(13), px(13), px(13))
        pill.addView(input, LinearLayout.LayoutParams(0, -2, 1f))
        pill.addView(send, LinearLayout.LayoutParams(px(46), px(46)).apply { marginStart = px(6) })
        root.addView(pill, LinearLayout.LayoutParams(-1, -2).apply { setMargins(px(14), px(4), px(14), px(14)) })
        pane.addView(root, FrameLayout.LayoutParams(-1, -1))

        edge?.background = edgeRing
        buildHello()
        buildSettings()
        updateMode()
        renderSend()
        setMark(false)
        note(
            if (Prefs.aiKey(ctx, Prefs.provider(ctx)).isEmpty()) {
                "Open Settings (top right) and paste a Gemini (free) or Claude API key to start. Ghost-Prime also needs the Accessibility switch from the Connection tab."
            } else {
                "Ask me to do something on this phone, like \"open YouTube and search for lo-fi music\"."
            }
        )
    }

    // ---------- Header status + mark ----------

    /** Word and colour for the header line while the Assistant tab is open. */
    fun status(): Pair<String, Int> = when {
        agent != null && waiting -> "Waiting for you" to R.color.gp_warn
        agent != null -> (if (steps > 0) "Working · step $steps" else "Working") to R.color.gp_accent
        Prefs.aiKey(ctx, Prefs.provider(ctx)).isEmpty() -> "Add an API key in Settings" to R.color.gp_warn
        else -> "Ready · $modeText" to R.color.gp_success
    }

    private fun setMark(working: Boolean) {
        val m = mark ?: return
        val d = ContextCompat.getDrawable(act, if (working) R.drawable.avd_ghost_working else R.drawable.avd_ghost_idle)
        m.setImageDrawable(d)
        if (Motion.on()) (d as? AnimatedVectorDrawable)?.start()
        if (markFloat == null) markFloat = Motion.float(m)
    }

    // ---------- Home: hello + suggestions (.ph-hello, .ph-sub, .ph-grid) ----------

    private fun buildHello() {
        val h = SpannableStringBuilder("What should I do ")
        val start = h.length
        h.append("for you?")
        h.setSpan(StyleSpan(Typeface.ITALIC), start, h.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        h.setSpan(ForegroundColorSpan(color(R.color.gp_accent_ink)), start, h.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        hello.addView(Gp.text(act, R.style.Ghost_Display, h), LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) })

        val sub = SpannableStringBuilder("I tap, type and swipe through your apps while you watch. ")
        val b = sub.length
        sub.append("I ask before anything that buys, sends, posts, deletes or calls.")
        sub.setSpan(StyleSpan(Typeface.BOLD), b, sub.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        sub.setSpan(ForegroundColorSpan(color(R.color.gp_text_1)), b, sub.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        hello.addView(Gp.text(act, R.style.Ghost_Body_Muted, sub), LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) })

        // Tapping a card only fills the composer; nothing runs until you press Send.
        val ideas = listOf(
            Triple(R.drawable.ic_search, "Find lo-fi music" to "YouTube · searches for you", "Open YouTube and search for lo-fi music"),
            Triple(R.drawable.ic_mail, "Read my newest email" to "Gmail · reads, doesn't send", "Open Gmail and tell me what my newest email says"),
            Triple(R.drawable.ic_history, "Set a 7:00 alarm" to "Clock · shows you first", "Open the Clock app and set an alarm for 7:00 tomorrow morning"),
            Triple(R.drawable.ic_shop, "Price-check headphones" to "Shopping · asks before buying", "Open the Amazon app and find the price of Sony WH-1000XM5 headphones"),
        )
        for (r in 0 until 2) {
            val row = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
            for (c in 0 until 2) {
                val (ic, words, prompt) = ideas[r * 2 + c]
                row.addView(
                    ideaCard(ic, words.first, words.second, prompt),
                    LinearLayout.LayoutParams(0, -1, 1f).apply {
                        if (c == 0) marginEnd = px(5) else marginStart = px(5)
                    }
                )
            }
            hello.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(if (r == 0) 18 else 10) })
        }
        list.addView(hello, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = px(10) })
    }

    private fun ideaCard(icon: Int, title: String, small: String, prompt: String) = LinearLayout(act).apply {
        orientation = LinearLayout.VERTICAL
        background = ContextCompat.getDrawable(act, R.drawable.bg_card)
        minimumHeight = px(108)
        setPadding(px(14), px(14), px(14), px(14))
        isClickable = true
        isFocusable = true
        contentDescription = "$title. $small"
        stateListAnimator = android.animation.AnimatorInflater.loadStateListAnimator(act, R.animator.press)
        addView(Gp.icon(act, icon, 22, R.color.gp_accent_ink), LinearLayout.LayoutParams(px(22), px(22)))
        addView(View(act), LinearLayout.LayoutParams(1, 0, 1f))
        addView(
            Gp.text(act, R.style.Ghost_Body, title).apply {
                textSize = 14.5f
                typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
            },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) }
        )
        addView(
            Gp.text(act, R.style.Ghost_Small, small).apply { textSize = 12f },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(4) }
        )
        setOnClickListener {
            input.setText(prompt)
            input.setSelection(prompt.length)
            input.requestFocus()
        }
    }

    // ---------- Settings ----------

    private fun buildSettings() {
        val ids = AiClient.PROVIDERS.keys.toList()
        providerSpin.adapter = ArrayAdapter(act, android.R.layout.simple_spinner_dropdown_item, AiClient.PROVIDERS.values.toList())
        providerSpin.background = ContextCompat.getDrawable(act, R.drawable.bg_input)
        providerSpin.minimumHeight = px(48)
        providerSpin.setPopupBackgroundResource(R.drawable.bg_menu)
        providerSpin.setSelection(ids.indexOf(Prefs.provider(ctx)).coerceAtLeast(0))
        providerSpin.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) = fillFor(ids[pos])
            override fun onNothingSelected(p: AdapterView<*>?) {}
        }
        keyField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        keyField.hint = "API key"
        modelField.hint = "Model"
        settings.addView(Gp.text(act, R.style.Ghost_Kicker, "Settings"))
        settings.addView(label("AI"))
        settings.addView(providerSpin, LinearLayout.LayoutParams(-1, -2))
        settings.addView(label("API key"))
        settings.addView(keyField, LinearLayout.LayoutParams(-1, -2))
        settings.addView(keyHint, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) })
        settings.addView(label("Model"))
        settings.addView(modelField, LinearLayout.LayoutParams(-1, -2))
        settings.addView(
            Button(act, null, 0, R.style.Ghost_Button_Primary).apply {
                text = "Save"
                Gp.lead(this, R.drawable.ic_done, 16)
                setOnClickListener {
                    val p = ids[providerSpin.selectedItemPosition]
                    val fallbackModel = AiClient.MODELS.getValue(p).first()
                    Prefs.saveAi(ctx, p, keyField.text.toString().trim(), modelField.text.toString().trim().ifEmpty { fallbackModel })
                    updateMode()
                    toggleSettings()
                    note("Saved. The key stays on this phone and is only sent to ${AiClient.PROVIDERS[p]}.")
                }
            },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) }
        )
        fillFor(Prefs.provider(ctx))
    }

    private fun fillFor(p: String) {
        keyField.setText(Prefs.aiKey(ctx, p))
        modelField.setText(Prefs.aiModel(ctx, p))
        keyHint.text = "${AiClient.KEY_HINT[p]}\nModels: ${AiClient.MODELS.getValue(p).joinToString(", ")}"
    }

    fun toggleSettings() {
        val show = settings.visibility != View.VISIBLE
        settings.visibility = if (show) View.VISIBLE else View.GONE
        if (show) Motion.enter(settings)
    }

    private fun updateMode() {
        val p = Prefs.provider(ctx)
        modeText = "${AiClient.PROVIDERS[p]?.substringBefore(' ')} · ${Prefs.aiModel(ctx, p)}"
        onStatus()
    }

    // ---------- Chat ----------

    private fun onSend() {
        if (destroyed) return
        agent?.let {
            it.stopped = true
            return
        } // the button is "Stop" while running
        val text = input.text.toString().trim()
        if (text.isEmpty()) return
        val p = Prefs.provider(ctx)
        val key = Prefs.aiKey(ctx, p)
        if (key.isEmpty()) {
            if (settings.visibility != View.VISIBLE) toggleSettings()
            note("Add your ${AiClient.PROVIDERS[p]} API key first.")
            return
        }
        if (!GhostAccessibilityService.isReady()) {
            note("Turn on the Accessibility switch first (Connection tab → 1), so Ghost-Prime can use the phone.")
            return
        }
        // The key is part of the identity too, so a corrected key takes effect without a new chat.
        val wanted = "$p:${Prefs.aiModel(ctx, p)}:${key.hashCode()}"
        if (provider == null || providerFor != wanted) {
            provider = AiClient.create(p, key, Prefs.aiModel(ctx, p))
            providerFor = wanted
        }
        input.setText("")
        bubble(text, user = true)
        val a = PhoneAgent(ctx, provider!!, agentUi)
        agent = a
        runStarted()
        Thread {
            val answer = try {
                a.run(text)
            } catch (e: Exception) {
                provider = null // a failed turn can leave a half-finished exchange: start fresh next time
                e.message ?: e.toString()
            }
            ui.post {
                if (destroyed) return@post
                bubble(answer, user = false)
                agent = null
                runEnded(a.stopped)
            }
        }.start()
    }

    fun newChat() {
        agent?.stopped = true
        provider = null
        list.removeAllViews()
        currentSteps = null
        list.addView(hello)
        hello.visibility = View.VISIBLE
        if (agent == null) island.hide()
    }

    fun destroy() {
        destroyed = true
        agent?.stopped = true
        ui.removeCallbacksAndMessages(null)
        Motion.end(markFloat)
        markFloat = null
        edgeRing.stop()
        island.release()
    }

    private fun runStarted() {
        steps = 0
        waiting = false
        currentSteps = null
        island.working("Working on it", "Starting…")
        renderSend()
        setMark(true)
        edgeRing.start()
        edge?.let { Motion.fade(it, true) }
        onStatus()
    }

    private fun runEnded(stopped: Boolean) {
        waiting = false
        currentSteps = null
        if (stopped) island.finished("Stopped. Nothing more will happen.", "You stopped the task")
        else island.finished("Done", if (steps == 1) "1 step" else "$steps steps")
        renderSend()
        setMark(false)
        edgeRing.stop()
        edge?.let { Motion.fade(it, false) }
        onStatus()
    }

    // Send (accent circle, arrow up) turns into Stop (tinted squircle, square) while a task runs.
    private fun renderSend() {
        val running = agent != null
        send.isEnabled = running || input.text.isNotBlank()
        val bg = if (running) R.drawable.bg_send_stop else R.drawable.bg_send
        if (send.tag == bg) {
            send.imageAlpha = if (send.isEnabled) 255 else 110
            return
        }
        send.tag = bg
        send.background = ContextCompat.getDrawable(act, bg)
        send.setImageResource(if (running) R.drawable.ic_stop else R.drawable.ic_send)
        send.imageTintList = android.content.res.ColorStateList.valueOf(color(if (running) R.color.gp_text_1 else R.color.gp_text_on_accent))
        send.imageAlpha = if (send.isEnabled) 255 else 110
        send.contentDescription = if (running) "Stop" else "Send"
        if (Motion.on()) {
            send.rotation = if (running) -90f else 0f
            send.scaleX = 0.6f
            send.scaleY = 0.6f
            send.translationY = if (running) 0f else Gp.dp(act, 7f)
            send.animate()
                .rotation(0f)
                .scaleX(1f)
                .scaleY(1f)
                .translationY(0f)
                .setDuration(220)
                .setInterpolator(Motion.easeIo)
                .start()
        }
    }

    private val agentUi = object : PhoneAgent.Ui {
        override fun step(label: String): (Boolean, String?) -> Unit {
            val row = StepRow(label)
            ui.post {
                if (destroyed) return@post
                steps++
                island.working("Working on it", "Step $steps · $label")
                onStatus()
                val group = currentSteps ?: stepGroup().also { currentSteps = it }
                group.addView(row.view, LinearLayout.LayoutParams(-1, -2))
                Motion.enter(row.view)
                scrollDown()
            }
            return { ok, err ->
                ui.post {
                    if (!destroyed) row.finish(ok, err)
                }
            }
        }

        override fun approve(action: String, details: String): Boolean = waitFor(action, false) { done ->
            approvalCard(action, details, done)
        }

        override fun ask(question: String): String = waitFor(question, "The user stopped the task.") { done ->
            askCard(question, done)
        }
    }

    // Shows a card on the main thread and blocks the agent thread until the user answers.
    private fun <T> waitFor(text: String, ifStopped: T, show: ((T) -> Unit) -> Unit): T {
        val latch = CountDownLatch(1)
        var answer: T = ifStopped
        ui.post {
            if (destroyed) {
                latch.countDown()
                return@post
            }
            show {
                answer = it
                latch.countDown()
            }
        }
        if (!inFront) Notifications.attention(ctx, text)
        while (!latch.await(500, TimeUnit.MILLISECONDS)) {
            if (destroyed || agent?.stopped == true) {
                Notifications.clearAttention(ctx)
                return ifStopped
            }
        }
        Notifications.clearAttention(ctx)
        return answer
    }

    private fun setWaiting(on: Boolean, what: String) {
        waiting = on
        if (on) island.waiting(what) else island.working("Working on it", if (steps > 0) "Step $steps" else "Continuing…")
        onStatus()
    }

    // ---------- Steps (.gp-steps / .gp-step is-run, is-done, is-fail) ----------

    private fun stepGroup(): LinearLayout {
        val g = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_steps)
            setPadding(px(4), px(4), px(4), px(4))
        }
        g.addView(
            Gp.text(act, R.style.Ghost_Small, "Steps on this phone").apply {
                textSize = 12f
                setTextColor(color(R.color.gp_text_2))
                setPadding(px(10), px(6), px(10), px(4))
            }
        )
        list.addView(g, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })
        Motion.enter(g)
        return g
    }

    private inner class StepRow(private val label: String) {
        val view = LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(px(10), px(8), px(10), px(8))
            background = ContextCompat.getDrawable(act, R.drawable.bg_step_run)
        }
        private val st = FrameLayout(act)
        private val spinner = Gp.icon(act, R.drawable.ring_spin, 16, R.color.gp_accent).apply { imageTintList = null }
        private val spin: Animator?
        private val txt = Gp.text(act, R.style.Ghost_Body_Muted, label).apply { textSize = 14f }
        private val col = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL }

        init {
            st.addView(spinner)
            view.addView(st, LinearLayout.LayoutParams(px(18), px(18)).apply { topMargin = px(1) })
            col.addView(txt)
            view.addView(col, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(10) })
            spin = Motion.spin(spinner, 800)
            view.contentDescription = "Running: $label"
        }

        fun finish(ok: Boolean, err: String?) {
            Motion.end(spin)
            st.removeAllViews()
            st.background = ContextCompat.getDrawable(act, if (ok) R.drawable.bg_st_done else R.drawable.bg_st_fail)
            val ic = Gp.icon(act, if (ok) R.drawable.ic_done else R.drawable.ic_close, 11, if (ok) R.color.gp_success else R.color.gp_danger)
            st.addView(ic)
            view.background = null
            view.contentDescription = "${if (ok) "Done" else "Failed"}: $label"
            if (err != null) {
                col.addView(
                    Gp.text(act, R.style.Ghost_Small, err.take(140)).apply { textSize = 12.5f },
                    LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(3) }
                )
            }
            if (ok) Motion.pop(st) else {
                txt.setTextColor(color(R.color.gp_text_1))
                Motion.shake(view)
            }
        }
    }

    // ---------- Approval sheet (.gp-approve) ----------

    private fun approvalCard(action: String, details: String, done: (Boolean) -> Unit) {
        currentSteps = null
        setWaiting(true, "Approve or deny below")
        val c = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_approve)
            setPadding(px(18), px(18), px(18), px(16))
        }
        val ring = GlowRing.approval(act, 24f)
        if (Motion.on()) {
            c.foreground = ring
            ring.start()
        }

        val head = LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        head.addView(
            FrameLayout(act).apply {
                background = ContextCompat.getDrawable(act, R.drawable.bg_approve_icon)
                addView(Gp.icon(act, R.drawable.ic_approval, 20, R.color.gp_text_on_accent))
            },
            LinearLayout.LayoutParams(px(38), px(38))
        )
        head.addView(
            LinearLayout(act).apply {
                orientation = LinearLayout.VERTICAL
                addView(Gp.text(act, R.style.Ghost_Kicker, "Needs your approval"))
                addView(Gp.text(act, R.style.Ghost_Title, "Approve this action?").apply { textSize = 18f }, LinearLayout.LayoutParams(-2, -2).apply { topMargin = px(4) })
            },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(12) }
        )
        c.addView(head)

        c.addView(
            LinearLayout(act).apply {
                orientation = LinearLayout.VERTICAL
                background = ContextCompat.getDrawable(act, R.drawable.bg_approve_what)
                setPadding(px(14), px(12), px(14), px(12))
                addView(Gp.text(act, R.style.Ghost_Label, "Action"))
                addView(
                    Gp.text(act, R.style.Ghost_Body, action).apply {
                        textSize = 15.5f
                        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                    },
                    LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(5) }
                )
                if (details.isNotEmpty()) {
                    addView(
                        Gp.text(act, R.style.Ghost_Body_Muted, details).apply { textSize = 14f },
                        LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) }
                    )
                }
            },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) }
        )

        var answered = false
        val btns = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
        fun finish(v: Boolean) {
            if (answered) return
            answered = true
            ring.stop()
            resolve(c, v, if (v) "Approved" else "Denied", action)
            setWaiting(false, "")
            done(v)
        }
        btns.addView(
            Button(act, null, 0, R.style.Ghost_Button).apply {
                text = "Deny"
                minHeight = px(54)
                setOnClickListener { finish(false) }
            },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = px(8) }
        )
        btns.addView(
            Button(act, null, 0, R.style.Ghost_Button_Primary).apply {
                text = "Approve"
                minHeight = px(54)
                Gp.lead(this, R.drawable.ic_done, 16)
                setOnClickListener { finish(true) }
            },
            LinearLayout.LayoutParams(0, -2, 1.35f)
        )
        c.addView(btns, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) })
        c.addView(
            Gp.text(act, R.style.Ghost_Small, "Nothing happens until you choose.").apply {
                gravity = Gravity.CENTER
                textSize = 12.5f
            },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) }
        )
        list.addView(c, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12); bottomMargin = px(6) })
        Motion.cardIn(c)
        scrollDown()
    }

    // ---------- Question card (.gp-ask) ----------

    private fun askCard(question: String, done: (String) -> Unit) {
        currentSteps = null
        setWaiting(true, "Answer the question below")
        val c = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_ask)
            setPadding(px(16), px(14), px(16), px(14))
        }
        c.addView(
            LinearLayout(act).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                addView(Gp.icon(act, R.drawable.ic_input, 16, R.color.gp_accent_ink), LinearLayout.LayoutParams(px(16), px(16)))
                addView(Gp.text(act, R.style.Ghost_Kicker, "Ghost-Prime asks"), LinearLayout.LayoutParams(-2, -2).apply { marginStart = px(8) })
            }
        )
        c.addView(Gp.text(act, R.style.Ghost_Body, question), LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) })
        val row = LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }
        val f = EditText(act, null, 0, R.style.Ghost_Input).apply {
            hint = "Your answer"
            if (Regex("password|code|pin|otp", RegexOption.IGNORE_CASE).containsMatchIn(question)) {
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
            }
        }
        var answered = false
        row.addView(f, LinearLayout.LayoutParams(0, -2, 1f))
        row.addView(
            Button(act, null, 0, R.style.Ghost_Button_Primary).apply {
                text = "Answer"
                setOnClickListener {
                    val answer = f.text.toString().trim()
                    if (answer.isEmpty() || answered) return@setOnClickListener
                    answered = true
                    resolve(c, null, "Answered", question)
                    setWaiting(false, "")
                    done(answer)
                }
            },
            LinearLayout.LayoutParams(-2, -2).apply { marginStart = px(8) }
        )
        c.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12) })
        list.addView(c, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12); bottomMargin = px(6) })
        Motion.cardIn(c)
        scrollDown()
    }

    /** A card once answered collapses to one row (.gp-resolved): icon + verb + what. */
    private fun resolve(card: LinearLayout, ok: Boolean?, verb: String, what: String) {
        card.foreground = null
        card.removeAllViews()
        card.orientation = LinearLayout.HORIZONTAL
        card.gravity = Gravity.CENTER_VERTICAL
        card.background = ContextCompat.getDrawable(act, R.drawable.bg_resolved)
        card.setPadding(px(12), px(10), px(12), px(10))
        card.addView(
            FrameLayout(act).apply {
                background = ContextCompat.getDrawable(act, if (ok == false) R.drawable.bg_resolved_no else R.drawable.bg_resolved_ok)
                addView(Gp.icon(act, if (ok == false) R.drawable.ic_close else R.drawable.ic_done, 12, if (ok == false) R.color.gp_text_2 else R.color.gp_success))
            },
            LinearLayout.LayoutParams(px(22), px(22))
        )
        val t = SpannableStringBuilder(verb)
        t.setSpan(StyleSpan(Typeface.BOLD), 0, t.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        t.setSpan(ForegroundColorSpan(color(R.color.gp_text_1)), 0, t.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        t.append("  ").append(what)
        card.addView(
            Gp.text(act, R.style.Ghost_Body_Muted, t).apply {
                textSize = 13.5f
                maxLines = 2
                ellipsize = TextUtils.TruncateAt.END
            },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(10) }
        )
        Motion.enter(card)
    }

    // ---------- Messages ----------

    private fun bubble(text: String, user: Boolean) {
        currentSteps = null
        if (user) hello.visibility = View.GONE
        val v: View = if (user) {
            // Your message (.gp-msg-user): crimson-tinted glass, right-aligned.
            Gp.text(act, R.style.Ghost_Body, text).apply {
                background = ContextCompat.getDrawable(act, R.drawable.bg_bubble_user)
                setPadding(px(14), px(10), px(14), px(11))
                maxWidth = (act.resources.displayMetrics.widthPixels * 0.84).toInt()
                setTextIsSelectable(true)
            }
        } else {
            // The agent's answer (.gp-msg-agent): plain text under a small byline with the mark.
            LinearLayout(act).apply {
                orientation = LinearLayout.VERTICAL
                addView(
                    Gp.text(act, R.style.Ghost_Small, "Ghost-Prime").apply {
                        textSize = 11.5f
                        typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                        compoundDrawablePadding = px(6)
                        gravity = Gravity.CENTER_VERTICAL
                        val d = ContextCompat.getDrawable(act, R.drawable.ic_ghost)?.mutate()
                        if (d != null) {
                            d.setBounds(0, 0, px(14), px(14))
                            setCompoundDrawablesRelative(d, null, null, null)
                        }
                    }
                )
                addView(
                    Gp.text(act, R.style.Ghost_Body, text).apply { setTextIsSelectable(true) },
                    LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) }
                )
            }
        }
        list.addView(
            v,
            LinearLayout.LayoutParams(if (user) -2 else -1, -2).apply {
                topMargin = px(if (user) 14 else 12)
                gravity = if (user) Gravity.END else Gravity.START
            }
        )
        Motion.enter(v)
        scrollDown()
    }

    private fun note(text: String) {
        currentSteps = null
        val v = Gp.text(act, R.style.Ghost_Small, text).apply {
            textSize = 13.5f
            setPadding(0, px(8), 0, px(4))
        }
        list.addView(v)
        Motion.enter(v)
        scrollDown()
    }

    private fun label(text: String) = Gp.text(act, R.style.Ghost_Label, text).apply { setPadding(0, px(14), 0, px(6)) }

    private fun scrollDown() = scroll.post { scroll.fullScroll(View.FOCUS_DOWN) }

    // ---------- Run island (.ph-island): the agent's live state above the conversation ----------

    private inner class RunIsland {
        val view = LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_island)
            setPadding(px(10), px(8), px(8), px(8))
            minimumHeight = px(64)
            visibility = View.GONE
        }
        private val markBox = FrameLayout(act)
        private val orbit = Gp.icon(act, R.drawable.ring_orbit, 40, R.color.gp_accent).apply { imageTintList = null }
        private val islMark = ImageView(act)
        private val title = Gp.text(act, R.style.Ghost_Title, "").apply {
            textSize = 15f
            setTextColor(color(R.color.gp_island_text))
            maxLines = 1
        }
        private val sub = Gp.text(act, R.style.Ghost_Small, "").apply {
            textSize = 12.5f
            setTextColor(color(R.color.gp_island_sub))
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
        }
        private val live = LiveDot(act)
        private val action = Button(act, null, 0, R.style.Ghost_Button).apply {
            minHeight = px(44)
            minimumHeight = px(44)
        }
        private var orbitSpin: Animator? = null

        init {
            markBox.addView(orbit)
            markBox.addView(islMark, FrameLayout.LayoutParams(px(24), px(24), Gravity.CENTER))
            view.addView(markBox, LinearLayout.LayoutParams(px(40), px(40)))
            view.addView(
                LinearLayout(act).apply {
                    orientation = LinearLayout.VERTICAL
                    addView(title)
                    addView(sub, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(3) })
                },
                LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(10); marginEnd = px(8) }
            )
            view.addView(live, LinearLayout.LayoutParams(px(24), px(24)).apply { marginEnd = px(10) })
            view.addView(action, LinearLayout.LayoutParams(-2, -2))
            view.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }

        private fun show() {
            if (view.visibility != View.VISIBLE) {
                view.visibility = View.VISIBLE
                Motion.enter(view)
            }
        }

        private fun orbiting(on: Boolean) {
            orbit.visibility = if (on) View.VISIBLE else View.INVISIBLE
            if (on && orbitSpin == null) orbitSpin = Motion.spin(orbit, 1600)
            if (!on) {
                Motion.end(orbitSpin)
                orbitSpin = null
                orbit.rotation = 0f
            }
        }

        private fun markState(working: Boolean) {
            val d = ContextCompat.getDrawable(act, if (working) R.drawable.avd_ghost_working else R.drawable.ic_ghost)?.mutate()
            islMark.setImageDrawable(d)
            if (working && Motion.on()) (d as? AnimatedVectorDrawable)?.start()
        }

        fun working(t: String, s: String) {
            show()
            if (title.text != t) title.text = t
            sub.text = s
            if (live.visibility != View.GONE || action.tag != "stop") {
                live.live(false)
                live.visibility = View.GONE
                orbiting(true)
                markState(true)
                action.tag = "stop"
                action.text = "Stop"
                action.contentDescription = null
                action.setPadding(px(14), 0, px(14), 0)
                action.compoundDrawablePadding = px(7)
                action.visibility = View.VISIBLE
                Gp.lead(action, R.drawable.ic_stop, 14)
                action.setOnClickListener { agent?.stopped = true }
            }
        }

        fun waiting(s: String) {
            show()
            title.text = "Waiting for you"
            sub.text = s
            orbiting(true)
            action.visibility = View.GONE
            action.tag = null
            live.visibility = View.VISIBLE
            live.tint(R.color.gp_warn)
            live.live(true)
        }

        fun finished(t: String, s: String) {
            show()
            title.text = t
            sub.text = s
            orbiting(false)
            markState(false)
            live.live(false)
            live.visibility = View.GONE
            action.visibility = View.VISIBLE
            action.tag = "close"
            action.text = ""
            action.contentDescription = "Close"
            Gp.lead(action, R.drawable.ic_close, 18)
            action.compoundDrawablePadding = 0
            action.setPadding(px(13), 0, px(13), 0)
            action.setOnClickListener { hide() }
        }

        fun hide() {
            orbiting(false)
            live.live(false)
            Motion.fade(view, false, 240)
        }

        fun release() {
            orbiting(false)
            live.live(false)
        }
    }
}
