package com.ghostprime.connector

import android.animation.Animator
import android.content.res.ColorStateList
import android.graphics.Rect
import android.graphics.Typeface
import android.graphics.drawable.AnimatedVectorDrawable
import android.os.Handler
import android.os.Looper
import android.text.Editable
import android.text.InputType
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextWatcher
import android.text.style.ForegroundColorSpan
import android.text.style.StyleSpan
import android.view.Gravity
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.content.ContextCompat
import androidx.core.view.doOnPreDraw

// The "Assistant" tab: the phone on its own. Chat with Gemini or Claude (the user's API key), and
// PhoneAgent does the task on this phone through the accessibility service. Built in code into the
// layout's assistantPane, styled after design/Phone.dc.html: the hello + suggestion cards, a run
// "island" with the live state, step lists, the approval sheet, the question card and the pill
// composer whose Send turns into Stop. Two modes: Talk reads replies aloud, Just do it never speaks.
// Anything sent or said while a task runs is queued and runs next. Approvals and questions also raise a notification when
// another app is in front.
class AssistantPanel(private val act: AppCompatActivity, private val pane: FrameLayout) {
    companion object { const val REQ_WAKE = 7005 }

    private val ui = Handler(Looper.getMainLooper())
    private val ctx = act.applicationContext
    private fun px(v: Int) = Gp.px(act, v)
    private fun color(id: Int) = Gp.color(act, id)

    private val list = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL; setPadding(px(20), px(4), px(20), px(16)) }
    private val scroll = ScrollView(act).apply { isVerticalScrollBarEnabled = false; clipToPadding = false }
    private val input = EditText(act, null, 0, R.style.Ghost_Input_Bare)
    private val send = ImageButton(act)
    private val settings = LinearLayout(act, null, 0, R.style.Ghost_Card).apply { visibility = View.GONE }
    private val island = RunIsland()
    private val hello = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL }
    private val mark: ImageView? = act.findViewById(R.id.headMark)
    private var markFloat: Animator? = null

    // Live status for the header ("Ready · Gemini · model", "Working · step 3", "Waiting for you").
    var onStatus: () -> Unit = {}
    private var modeText = ""
    private var currentSteps: LinearLayout? = null

    private val ears = Ears(act, { heard(it) }, { on, partial -> renderMic(on, partial) }, { note(it) }, { MainActivity.front })
    private val mic = ImageButton(act)
    private val talkTab = TextView(act, null, 0, R.style.Ghost_Tab)
    private val instantTab = TextView(act, null, 0, R.style.Ghost_Tab)
    private val queueLine = Gp.text(act, R.style.Ghost_Small)
    private val rows = HashMap<Int, StepRow>() // running steps by id
    private val cards = HashMap<Engine.Question, LinearLayout>()
    private var wasRunning = false
    private val wakeSwitch = SwitchCompat(act)
    private val petSwitch = SwitchCompat(act)
    // Keep these above init: buildSettings() runs there, and a field declared below init is still null then.
    private val providerSpin = Spinner(act)
    private val keyField = EditText(act, null, 0, R.style.Ghost_Input)
    private val modelField = EditText(act, null, 0, R.style.Ghost_Input)
    private val keyHint = Gp.text(act, R.style.Ghost_Small)
    // Only for Azure: whose resource, a yes for an address that isn't Microsoft's, and what the test message found.
    private val baseLabel = label("Address")
    private val baseField = EditText(act, null, 0, R.style.Ghost_Input)
    private val modelLabel = label("Model")
    private val limitLabel = label("Stop Azure for the month at")
    private val limitSpin = Spinner(act)
    private val limitNote = Gp.text(act, R.style.Ghost_Small, "")
    private val trust = CheckBox(act)
    private val verdict = Gp.text(act, R.style.Ghost_Small)
    private val saveButton = Button(act, null, 0, R.style.Ghost_Button_Primary)

    // The Engine's events, drawn as this tab's bubbles, steps and cards.
    private val face = object : Engine.Face {
        override fun user(text: String) = bubble(text, user = true)
        override fun answer(text: String, stopped: Boolean, failed: Boolean) {
            bubble(text, user = false)
            if (!wasRunning) return // an old message, shown again
            wasRunning = false
            if (stopped) island.finished("Stopped. Nothing more will happen.", "You stopped the task")
            else island.finished(if (failed) "Didn't finish" else "Done", if (Engine.steps == 1) "1 step" else "${Engine.steps} steps")
        }
        override fun note(text: String) = this@AssistantPanel.note(text)
        override fun giveBack(text: String) {
            input.setText(text)
            input.setSelection(text.length)
            if (Prefs.aiKey(ctx, Prefs.provider(ctx)).isEmpty() && settings.visibility != View.VISIBLE) toggleSettings()
        }
        override fun step(id: Int, label: String) {
            val row = StepRow(label)
            rows[id] = row
            val group = currentSteps ?: stepGroup().also { currentSteps = it }
            group.addView(row.view, LinearLayout.LayoutParams(-1, -2))
            Motion.enter(row.view)
            scrollDown()
        }
        override fun stepDone(id: Int, ok: Boolean, err: String?) { rows.remove(id)?.finish(ok, err) }
        override fun waiting(q: Engine.Question) { cards[q] = if (q.approval) approvalCard(q) else askCard(q) }
        override fun resolved(q: Engine.Question, answer: Any?) {
            val card = cards.remove(q) ?: return
            resolve(card, if (q.approval) answer == true else null, if (answer == null) "Stopped" else if (!q.approval) "Answered" else if (answer == true) "Approved" else "Denied", q.text)
        }
        override fun cleared() {
            list.removeAllViews()
            currentSteps = null
            list.addView(hello)
            hello.visibility = View.VISIBLE
            if (!Engine.running) island.hide()
        }
        override fun changed() {
            val q = Engine.question
            if (Engine.running) {
                if (!wasRunning) { currentSteps = null; setMark(true) }
                wasRunning = true
                if (q != null) island.waiting(if (q.approval) "Approve or deny below" else "Answer the question below")
                else island.working("Working on it", if (Engine.steps > 0) "Step ${Engine.steps}" else "Starting…")
            } else setMark(false)
            queueLine.visibility = if (Engine.queue.isEmpty()) View.GONE else View.VISIBLE
            queueLine.text = "Next (${Engine.queue.size}): ${Engine.queue.joinToString(" · ")}  — tap to clear"
            renderModes()
            renderSend()
            onStatus()
        }
    }

    init {
        val root = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL }
        root.addView(island.view, LinearLayout.LayoutParams(-1, -2).apply { setMargins(px(12), 0, px(12), px(6)) })
        // Inside the scrolling part: the settings are taller than a small phone's screen.
        val body = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL }
        body.addView(settings, LinearLayout.LayoutParams(-1, -2).apply { setMargins(px(16), 0, px(16), px(8)) })
        body.addView(list)
        scroll.addView(body)
        root.addView(scroll, LinearLayout.LayoutParams(-1, 0, 1f))

        // Mode switch: the same segmented control as the tabs on top.
        val modes = LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_tabs)
            setPadding(px(4), px(4), px(4), px(4))
        }
        talkTab.text = "Talk"
        instantTab.text = "Just do it"
        talkTab.setOnClickListener { Engine.instant = false }
        instantTab.setOnClickListener { Engine.instant = true }
        for (t in listOf(talkTab, instantTab)) {
            t.gravity = Gravity.CENTER
            modes.addView(t, LinearLayout.LayoutParams(0, px(40), 1f))
        }
        queueLine.maxLines = 2
        queueLine.ellipsize = android.text.TextUtils.TruncateAt.END
        queueLine.setPadding(px(20), px(6), px(20), px(6))
        queueLine.visibility = View.GONE
        queueLine.setOnClickListener { Engine.clearQueue() }
        root.addView(queueLine, LinearLayout.LayoutParams(-1, -2))
        root.addView(modes, LinearLayout.LayoutParams(-1, -2).apply { setMargins(px(14), px(4), px(14), px(4)) })

        // Composer (.ph-composer): one glass pill, field + mic + round Send.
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
        input.setOnEditorActionListener { _, id, _ -> if (id == EditorInfo.IME_ACTION_SEND) { onSend(); true } else false }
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
        mic.stateListAnimator = android.animation.AnimatorInflater.loadStateListAnimator(act, R.animator.press)
        mic.setImageResource(R.drawable.ic_mic)
        mic.scaleType = ImageView.ScaleType.FIT_CENTER
        mic.setPadding(px(12), px(12), px(12), px(12))
        mic.setOnClickListener { Ears.resume = null; Engine.hush(); ears.toggle() }
        pill.addView(mic, LinearLayout.LayoutParams(px(46), px(46)).apply { marginStart = px(6) })
        pill.addView(send, LinearLayout.LayoutParams(px(46), px(46)).apply { marginStart = px(6) })
        root.addView(pill, LinearLayout.LayoutParams(-1, -2).apply { setMargins(px(14), px(4), px(14), px(14)) })
        pane.addView(root, FrameLayout.LayoutParams(-1, -1))

        buildHello()
        buildSettings()
        updateMode()
        renderMic(false, "")
        setMark(false)
        Engine.attach(face)
        if (hello.visibility == View.VISIBLE) note(if (Prefs.aiKey(ctx, Prefs.provider(ctx)).isEmpty())
            "Open Settings (top right) and paste a Gemini (free), Claude or Azure API key to start. Ghost-Prime also needs the Accessibility switch from the Connection tab."
        else "Ask me to do something, or leave this app and tap the floating ghost: it works over every app.")
    }

    // ---------- Modes, voice, queue ----------

    private fun renderModes() {
        for ((t, on) in listOf(talkTab to !Engine.instant, instantTab to Engine.instant)) {
            t.background = ContextCompat.getDrawable(act, if (on) R.drawable.bg_tab_on else R.drawable.bg_tab_off)
            t.setTextColor(color(if (on) R.color.gp_text_1 else R.color.gp_text_2))
            t.isSelected = on
        }
    }

    private fun renderMic(on: Boolean, partial: String) {
        mic.background = ContextCompat.getDrawable(act, if (on) R.drawable.bg_mic_on else R.drawable.bg_mic)
        mic.setColorFilter(color(if (on) R.color.gp_text_on_accent else R.color.gp_text_1))
        mic.contentDescription = if (on) "Stop listening" else "Speak tasks"
        // The words go in the hint, not the field, so a half-typed message is never overwritten.
        input.hint = if (!on) "Ask Ghost-Prime…" else partial.ifEmpty { "Listening… say one task after another" }
    }

    private fun heard(text: String) {
        Notifications.ensurePermission(act)
        if (!Engine.heard(text)) ears.cancel()
    }

    fun onMicPermission(granted: Boolean) {
        if (granted) ears.start() else note("Allow the microphone to speak tasks.")
    }

    fun stopListening() { if (Ears.resume === ears) Ears.resume = null; ears.cancel() }

    fun destroy() {
        Engine.detach(face) // a running task goes on: the floating ghost shows it
        stopListening()
        ears.destroy()
        // A switch between Night and Day builds a new screen: nothing may go on turning in this one.
        Motion.end(markFloat)
        rows.values.forEach { it.still() }
        cards.values.forEach { (it.foreground as? GlowRing)?.stop() }
        island.still()
    }

    // ---------- Header status + mark ----------

    /** Word and colour for the header line while the Assistant tab is open. */
    fun status(): Pair<String, Int> = when {
        Engine.question != null -> "Waiting for you" to R.color.gp_warn
        Engine.running -> (if (Engine.steps > 0) "Working · step ${Engine.steps}" else "Working") to R.color.gp_accent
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
                row.addView(ideaCard(ic, words.first, words.second, prompt), LinearLayout.LayoutParams(0, -1, 1f).apply {
                    if (c == 0) marginEnd = px(5) else marginStart = px(5)
                })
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
        addView(Gp.text(act, R.style.Ghost_Body, title).apply { textSize = 14.5f; typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })
        addView(Gp.text(act, R.style.Ghost_Small, small).apply { textSize = 12f }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(4) })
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
        providerSpin.onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: android.widget.AdapterView<*>?, v: View?, pos: Int, id: Long) = fillFor(ids[pos])
            override fun onNothingSelected(p: android.widget.AdapterView<*>?) {}
        }
        keyField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        keyField.hint = "API key"
        baseField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        baseField.hint = "my-resource, or its whole address"
        modelField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS // a name must not be "corrected"
        trust.setTextAppearance(R.style.Ghost_Body)
        trust.buttonTintList = ColorStateList.valueOf(color(R.color.gp_accent_ink))
        trust.minHeight = px(48)
        verdict.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        settings.addView(Gp.text(act, R.style.Ghost_Kicker, "Settings"))
        wakeSwitch.text = "“Hey Ghost”"
        wakeSwitch.setTextAppearance(R.style.Ghost_Body)
        wakeSwitch.isChecked = Prefs.wake(ctx)
        wakeSwitch.setOnClickListener { setWake(wakeSwitch.isChecked) }
        settings.addView(wakeSwitch, LinearLayout.LayoutParams(-1, px(48)).apply { topMargin = px(8) })
        settings.addView(Gp.text(act, R.style.Ghost_Small, "Say it any time, also with the screen off or locked, wait for the buzz, then say what you want. It listens on this phone only, and uses extra battery."))
        petSwitch.text = "Floating ghost"
        petSwitch.setTextAppearance(R.style.Ghost_Body)
        petSwitch.isChecked = Prefs.pet(ctx)
        petSwitch.setOnClickListener { Prefs.savePet(ctx, petSwitch.isChecked); GhostPet.refresh() }
        settings.addView(petSwitch, LinearLayout.LayoutParams(-1, px(48)).apply { topMargin = px(8) })
        settings.addView(Gp.text(act, R.style.Ghost_Small, "Sits on top of your other apps. Tap it to talk, hold it to draw on the screen, drag it anywhere. You can also call it from the quick settings tile, or by choosing Ghost-Prime as the phone's digital assistant app."))
        settings.addView(Button(act, null, 0, R.style.Ghost_Button).apply {
            text = "Make Ghost-Prime the assistant app"
            setOnClickListener {
                runCatching { act.startActivity(android.content.Intent(android.provider.Settings.ACTION_VOICE_INPUT_SETTINGS)) }
                    .onFailure { note("Open the phone's Settings and search for \"Digital assistant app\".") }
            }
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) })
        settings.addView(label("AI"))
        settings.addView(providerSpin, LinearLayout.LayoutParams(-1, -2))
        settings.addView(baseLabel)
        settings.addView(baseField, LinearLayout.LayoutParams(-1, -2))
        settings.addView(label("API key"))
        settings.addView(keyField, LinearLayout.LayoutParams(-1, -2))
        settings.addView(keyHint, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) })
        settings.addView(modelLabel)
        settings.addView(modelField, LinearLayout.LayoutParams(-1, -2))
        settings.addView(verdict, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })
        settings.addView(trust, LinearLayout.LayoutParams(-1, -2))
        saveButton.text = "Save"
        Gp.lead(saveButton, R.drawable.ic_done, 16)
        saveButton.setOnClickListener { save(ids[providerSpin.selectedItemPosition]) }
        settings.addView(saveButton, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) })
        limitSpin.adapter = ArrayAdapter(act, android.R.layout.simple_spinner_dropdown_item, AzureMeter.LIMITS.map { if (it == 0L) "Never" else "${AzureMeter.words(it)} tokens" })
        limitSpin.background = ContextCompat.getDrawable(act, R.drawable.bg_input)
        limitSpin.minimumHeight = px(48)
        limitSpin.setPopupBackgroundResource(R.drawable.bg_menu)
        limitSpin.onItemSelectedListener = object : android.widget.AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: android.widget.AdapterView<*>?, v: View?, pos: Int, id: Long) = AzureMeter.saveLimit(ctx, AzureMeter.LIMITS[pos])
            override fun onNothingSelected(p: android.widget.AdapterView<*>?) {}
        }
        limitSpin.id = View.generateViewId()
        limitLabel.labelFor = limitSpin.id
        settings.addView(limitLabel)
        settings.addView(limitSpin, LinearLayout.LayoutParams(-1, -2))
        settings.addView(limitNote, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) })
        fillFor(Prefs.provider(ctx))
    }

    private fun fillFor(p: String) {
        val azure = p == "azure"
        keyField.setText(Prefs.aiKey(ctx, p))
        modelField.setText(Prefs.aiModel(ctx, p))
        baseField.setText(Prefs.aiBase(ctx, p))
        baseLabel.visibility = if (azure) View.VISIBLE else View.GONE
        baseField.visibility = baseLabel.visibility
        modelLabel.text = if (azure) "Deployment" else "Model"
        modelField.hint = if (azure) "Its name in Azure, such as gpt-6-luna" else "Model"
        keyHint.text = AiClient.KEY_HINT[p] + (AiClient.MODELS[p]?.let { "\nModels: ${it.joinToString(", ")}" } ?: "")
        trust.visibility = View.GONE
        verdict.visibility = View.GONE
        for (v in listOf(limitLabel, limitSpin, limitNote)) v.visibility = baseLabel.visibility
        limitSpin.setSelection(AzureMeter.LIMITS.indexOf(AzureMeter.limit(ctx)).coerceAtLeast(0))
        limitNote.text = "${AzureMeter.words(AzureMeter.used(ctx))} tokens used on this phone this month. Azure bills you for them, and its own budgets only send a warning. At the number you pick I stop asking it until next month, also in the middle of a task."
    }

    private fun save(p: String) {
        val key = keyField.text.toString().trim()
        val model = modelField.text.toString().trim()
        if (!AiClient.canBeKey(key)) return tell(AiClient.NOT_A_KEY, keyField)
        if (p == "azure" && (key.isNotEmpty() || Prefs.aiKey(ctx, p).isEmpty())) return saveAzure(key, model)
        Prefs.saveAi(ctx, p, key, model.ifEmpty { AiClient.MODELS[p]?.first() ?: "" }, if (key.isEmpty()) "" else Prefs.aiBase(ctx, p))
        saved(if (key.isEmpty()) "${AiClient.PROVIDERS[p]}: the key is gone from this phone." else "Saved. The key stays locked on this phone and is only sent to ${AiClient.PROVIDERS[p]}.")
    }

    private fun saved(words: String) {
        updateMode()
        if (settings.visibility == View.VISIBLE) toggleSettings()
        note(words)
    }

    /** Checks what was typed, then asks Azure itself: a wrong address, key or name shows here, and not in the middle of a task. */
    private fun saveAzure(key: String, model: String) {
        val at = try { AzureAddress.parse(baseField.text.toString()) } catch (e: IllegalArgumentException) { return tell(e.message!!, baseField) }
        val name = model.ifEmpty { at.deployment }
        if (key.isEmpty()) return tell("Paste the key too: Key 1 or Key 2 of that resource.", keyField)
        if (name.isEmpty()) return tell("Enter the deployment's name, as it is called in Azure.", modelField)
        val agreed = at.known || Prefs.aiBase(ctx, "azure").startsWith("https://${at.host}/") || trust.isChecked && trust.tag == at.host
        if (!agreed) {
            trust.tag = at.host
            trust.isChecked = false
            trust.text = "Use this address anyway"
            trust.visibility = View.VISIBLE
            return tell("${at.host} isn't one of Microsoft's addresses, and it would get your key. Tick the box only if you know whose it is.", null)
        }
        modelField.setText(name)
        trust.visibility = View.GONE
        tell("Asking Azure…", null, R.color.gp_text_2)
        saveButton.isEnabled = false
        providerSpin.isEnabled = false
        Thread {
            val found = runCatching { Azure.check(key, name, at.base) }
            act.runOnUiThread {
                saveButton.isEnabled = true
                providerSpin.isEnabled = true
                found.onFailure { tell(it.message ?: it.toString(), null) }.onSuccess { busy ->
                    Prefs.saveAi(ctx, "azure", key, name, at.base)
                    baseField.setText(at.base)
                    verdict.visibility = View.GONE
                    saved("Saved${if (busy == null) " and tested." else ". $busy"} The key stays locked on this phone and is only sent to ${at.host}.")
                }
            }
        }.start()
    }

    /** One line right under the field it is about, or above Save when it is about all of them. */
    private fun tell(words: String, field: EditText?, colour: Int = R.color.gp_warn) {
        val under = settings.indexOfChild(verdict) - 1
        if (settings.getChildAt(under) !== (field ?: modelField)) {
            settings.removeView(verdict)
            settings.addView(verdict, settings.indexOfChild(field ?: modelField) + 1)
        }
        verdict.text = words
        verdict.setTextColor(color(colour))
        verdict.visibility = View.VISIBLE
        field?.requestFocus()
        // Once it has its size: into view, with the box to tick when there is one.
        verdict.doOnPreDraw { it.requestRectangleOnScreen(Rect(0, 0, it.width, it.height + if (trust.isShown) trust.height else 0)) }
    }

    private fun setWake(on: Boolean) {
        if (on && !WakeService.allowed(act)) {
            wakeSwitch.isChecked = false
            act.requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO), REQ_WAKE)
            return
        }
        wakeSwitch.isChecked = on
        Prefs.saveWake(ctx, on)
        if (!on) { WakeService.stop(ctx); return note("Hey Ghost is off.") }
        WakeService.startIfWanted(act)
        note("Hey Ghost is on. Say \"Hey Ghost\", wait for the buzz, then say what you want.")
        // Phones, Samsung ones above all, put background apps to sleep; this is the switch that stops it.
        val pm = act.getSystemService(android.os.PowerManager::class.java)
        if (!pm.isIgnoringBatteryOptimizations(act.packageName)) runCatching {
            act.startActivity(android.content.Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, android.net.Uri.parse("package:${act.packageName}")))
        }
    }

    fun onWakePermission(granted: Boolean) {
        if (granted) setWake(true) else note("\"Hey Ghost\" needs the microphone.")
    }

    fun toggleSettings() {
        petSwitch.isChecked = Prefs.pet(ctx)
        wakeSwitch.isChecked = Prefs.wake(ctx) // the notification can switch it off too
        val show = settings.visibility != View.VISIBLE
        settings.visibility = if (show) View.VISIBLE else View.GONE
        if (show) { Motion.enter(settings); scroll.post { scroll.smoothScrollTo(0, 0) } }
    }

    private fun updateMode() {
        val p = Prefs.provider(ctx)
        modeText = "${AiClient.PROVIDERS[p]?.substringBefore(' ')} · ${Prefs.aiModel(ctx, p)}"
        onStatus()
    }

    // ---------- Chat ----------

    private fun onSend() {
        val text = input.text.toString().trim()
        if (text.isEmpty()) { if (Engine.running) Engine.stopAll(); return } // an empty box makes the button "Stop"
        Notifications.ensurePermission(act) // approvals wait behind a notification while the phone is locked
        input.setText("") // comes back through giveBack when it can't run yet
        Engine.submit(text)
    }

    fun newChat() = Engine.newChat()

    // Send (accent circle, arrow up) turns into Stop (tinted squircle, square) while a task runs and
    // the box is empty; with text in it, it stays Send and queues.
    private fun renderSend() {
        val running = Engine.running && input.text.isBlank()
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
            send.scaleX = 0.6f; send.scaleY = 0.6f
            send.translationY = if (running) 0f else Gp.dp(act, 7f)
            send.animate().rotation(0f).scaleX(1f).scaleY(1f).translationY(0f).setDuration(220).setInterpolator(Motion.easeIo).start()
        }
    }

    // ---------- Steps (.gp-steps / .gp-step is-run, is-done, is-fail) ----------

    private fun stepGroup(): LinearLayout {
        val g = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_steps)
            setPadding(px(4), px(4), px(4), px(4))
        }
        g.addView(Gp.text(act, R.style.Ghost_Small, "Steps on this phone").apply {
            textSize = 12f
            setTextColor(color(R.color.gp_text_2))
            setPadding(px(10), px(6), px(10), px(4))
        })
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

        fun still() = Motion.end(spin)

        fun finish(ok: Boolean, err: String?) {
            still()
            st.removeAllViews()
            st.background = ContextCompat.getDrawable(act, if (ok) R.drawable.bg_st_done else R.drawable.bg_st_fail)
            val ic = Gp.icon(act, if (ok) R.drawable.ic_done else R.drawable.ic_close, 11, if (ok) R.color.gp_success else R.color.gp_danger)
            st.addView(ic)
            view.background = null
            view.contentDescription = "${if (ok) "Done" else "Failed"}: $label"
            if (err != null) col.addView(Gp.text(act, R.style.Ghost_Small, err.take(140)).apply { textSize = 12.5f },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(3) })
            if (ok) Motion.pop(st) else { txt.setTextColor(color(R.color.gp_text_1)); Motion.shake(view) }
        }
    }

    // ---------- Approval sheet (.gp-approve) ----------

    private fun approvalCard(q: Engine.Question): LinearLayout {
        val action = q.text
        val details = q.details
        currentSteps = null
        val c = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_approve)
            setPadding(px(18), px(18), px(18), px(16))
        }
        val ring = GlowRing.approval(act, 24f)
        if (Motion.on()) { c.foreground = ring; ring.start() }

        val head = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        head.addView(FrameLayout(act).apply {
            background = ContextCompat.getDrawable(act, R.drawable.bg_approve_icon)
            addView(Gp.icon(act, R.drawable.ic_approval, 20, R.color.gp_text_on_accent))
        }, LinearLayout.LayoutParams(px(38), px(38)))
        head.addView(LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            addView(Gp.text(act, R.style.Ghost_Kicker, "Needs your approval"))
            addView(Gp.text(act, R.style.Ghost_Title, "Approve this action?").apply { textSize = 18f }, LinearLayout.LayoutParams(-2, -2).apply { topMargin = px(4) })
        }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(12) })
        c.addView(head)

        c.addView(LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_approve_what)
            setPadding(px(14), px(12), px(14), px(12))
            addView(Gp.text(act, R.style.Ghost_Label, "Action"))
            addView(Gp.text(act, R.style.Ghost_Body, action).apply { textSize = 15.5f; typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(5) })
            if (details.isNotEmpty()) addView(Gp.text(act, R.style.Ghost_Body_Muted, details).apply { textSize = 14f },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) })
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) })

        val btns = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
        btns.addView(Button(act, null, 0, R.style.Ghost_Button).apply {
            text = "Deny"
            minHeight = px(54)
            setOnClickListener { Engine.resolve(q, false) }
        }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = px(8) })
        btns.addView(Button(act, null, 0, R.style.Ghost_Button_Primary).apply {
            text = "Approve"
            minHeight = px(54)
            Gp.lead(this, R.drawable.ic_done, 16)
            setOnClickListener { Engine.resolve(q, true) }
        }, LinearLayout.LayoutParams(0, -2, 1.35f))
        c.addView(btns, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) })
        c.addView(Gp.text(act, R.style.Ghost_Small, "Nothing happens until you choose.").apply { gravity = Gravity.CENTER; textSize = 12.5f },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })
        list.addView(c, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12); bottomMargin = px(6) })
        Motion.cardIn(c)
        scrollDown()
        return c
    }

    // ---------- Question card (.gp-ask) ----------

    private fun askCard(q: Engine.Question): LinearLayout {
        val question = q.text
        currentSteps = null
        val c = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            background = ContextCompat.getDrawable(act, R.drawable.bg_ask)
            setPadding(px(16), px(14), px(16), px(14))
        }
        c.addView(LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(Gp.icon(act, R.drawable.ic_input, 16, R.color.gp_accent_ink), LinearLayout.LayoutParams(px(16), px(16)))
            addView(Gp.text(act, R.style.Ghost_Kicker, "Ghost-Prime asks"), LinearLayout.LayoutParams(-2, -2).apply { marginStart = px(8) })
        })
        c.addView(Gp.text(act, R.style.Ghost_Body, question), LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) })
        val row = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val f = EditText(act, null, 0, R.style.Ghost_Input).apply {
            hint = "Your answer"
            if (Regex("password|code|pin|otp", RegexOption.IGNORE_CASE).containsMatchIn(question))
                inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        }
        row.addView(f, LinearLayout.LayoutParams(0, -2, 1f))
        row.addView(Button(act, null, 0, R.style.Ghost_Button_Primary).apply {
            text = "Answer"
            setOnClickListener { f.text.toString().trim().takeIf { it.isNotEmpty() }?.let { Engine.resolve(q, it) } }
        }, LinearLayout.LayoutParams(-2, -2).apply { marginStart = px(8) })
        c.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12) })
        list.addView(c, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12); bottomMargin = px(6) })
        Motion.cardIn(c)
        scrollDown()
        return c
    }

    /** A card once answered collapses to one row (.gp-resolved): icon + verb + what. */
    private fun resolve(card: LinearLayout, ok: Boolean?, verb: String, what: String) {
        (card.foreground as? GlowRing)?.stop()
        card.foreground = null
        card.removeAllViews()
        card.orientation = LinearLayout.HORIZONTAL
        card.gravity = Gravity.CENTER_VERTICAL
        card.background = ContextCompat.getDrawable(act, R.drawable.bg_resolved)
        card.setPadding(px(12), px(10), px(12), px(10))
        card.addView(FrameLayout(act).apply {
            background = ContextCompat.getDrawable(act, if (ok == false) R.drawable.bg_resolved_no else R.drawable.bg_resolved_ok)
            addView(Gp.icon(act, if (ok == false) R.drawable.ic_close else R.drawable.ic_done, 12, if (ok == false) R.color.gp_text_2 else R.color.gp_success))
        }, LinearLayout.LayoutParams(px(22), px(22)))
        val t = SpannableStringBuilder(verb)
        t.setSpan(StyleSpan(Typeface.BOLD), 0, t.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        t.setSpan(ForegroundColorSpan(color(R.color.gp_text_1)), 0, t.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        t.append("  ").append(what)
        card.addView(Gp.text(act, R.style.Ghost_Body_Muted, t).apply { textSize = 13.5f; maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END },
            LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(10) })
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
                addView(Gp.text(act, R.style.Ghost_Small, "Ghost-Prime").apply {
                    textSize = 11.5f
                    typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL)
                    compoundDrawablePadding = px(6)
                    gravity = Gravity.CENTER_VERTICAL
                    val d = ContextCompat.getDrawable(act, R.drawable.ic_ghost)!!.mutate()
                    d.setBounds(0, 0, px(14), px(14))
                    setCompoundDrawablesRelative(d, null, null, null)
                })
                addView(Gp.text(act, R.style.Ghost_Body, text).apply { setTextIsSelectable(true) },
                    LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) })
            }
        }
        list.addView(v, LinearLayout.LayoutParams(if (user) -2 else -1, -2).apply {
            topMargin = px(if (user) 14 else 12)
            gravity = if (user) Gravity.END else Gravity.START
        })
        Motion.enter(v)
        scrollDown()
    }

    private fun note(text: String) {
        currentSteps = null
        val v = Gp.text(act, R.style.Ghost_Small, text).apply { textSize = 13.5f; setPadding(0, px(8), 0, px(4)) }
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
        private val title = Gp.text(act, R.style.Ghost_Title, "").apply { textSize = 15f; setTextColor(color(R.color.gp_island_text)); maxLines = 1 }
        private val sub = Gp.text(act, R.style.Ghost_Small, "").apply {
            textSize = 12.5f; setTextColor(color(R.color.gp_island_sub)); maxLines = 1; ellipsize = android.text.TextUtils.TruncateAt.END
        }
        private val live = LiveDot(act)
        private val action = Button(act, null, 0, R.style.Ghost_Button).apply { minHeight = px(44); minimumHeight = px(44) }
        private var orbitSpin: Animator? = null

        init {
            markBox.addView(orbit)
            markBox.addView(islMark, FrameLayout.LayoutParams(px(24), px(24), Gravity.CENTER))
            view.addView(markBox, LinearLayout.LayoutParams(px(40), px(40)))
            view.addView(LinearLayout(act).apply {
                orientation = LinearLayout.VERTICAL
                addView(title)
                addView(sub, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(3) })
            }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(10); marginEnd = px(8) })
            view.addView(live, LinearLayout.LayoutParams(px(24), px(24)).apply { marginEnd = px(10) })
            view.addView(action, LinearLayout.LayoutParams(-2, -2))
            view.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }

        private fun show() {
            if (view.visibility != View.VISIBLE) { view.visibility = View.VISIBLE; Motion.enter(view) }
        }

        private fun orbiting(on: Boolean) {
            orbit.visibility = if (on) View.VISIBLE else View.INVISIBLE
            if (on && orbitSpin == null) orbitSpin = Motion.spin(orbit, 1600)
            if (!on) { Motion.end(orbitSpin); orbitSpin = null; orbit.rotation = 0f }
        }

        private fun markState(working: Boolean) {
            val d = ContextCompat.getDrawable(act, if (working) R.drawable.avd_ghost_working else R.drawable.ic_ghost)!!.mutate()
            islMark.setImageDrawable(d)
            if (working && Motion.on()) (d as? AnimatedVectorDrawable)?.start()
        }

        fun working(t: String, s: String) {
            show()
            if (title.text != t) title.text = t
            sub.text = s
            if (live.visibility != View.GONE || action.tag != "stop") {
                live.live(false); live.visibility = View.GONE
                orbiting(true)
                markState(true)
                action.tag = "stop"
                action.text = "Stop"
                action.contentDescription = null
                action.setPadding(px(14), 0, px(14), 0)
                action.compoundDrawablePadding = px(7)
                action.visibility = View.VISIBLE
                Gp.lead(action, R.drawable.ic_stop, 14)
                action.setOnClickListener { Engine.stopAll() }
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
            live.live(false); live.visibility = View.GONE
            action.visibility = View.VISIBLE
            action.tag = "close"
            action.text = ""
            action.contentDescription = "Close"
            Gp.lead(action, R.drawable.ic_close, 18)
            action.compoundDrawablePadding = 0
            action.setPadding(px(13), 0, px(13), 0)
            action.setOnClickListener { hide() }
        }

        fun still() {
            orbiting(false)
            live.live(false)
        }

        fun hide() {
            still()
            Motion.fade(view, false, 240)
        }
    }
}
