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
import android.widget.AdapterView
import android.widget.ArrayAdapter
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.Spinner
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.appcompat.widget.SwitchCompat
import androidx.core.content.ContextCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.children
import androidx.core.view.doOnPreDraw
import androidx.core.widget.doAfterTextChanged

// The "Assistant" tab: the phone on its own. Chat with Gemini, Claude or Azure (the user's API key), and
// PhoneAgent does the task on this phone through the accessibility service. Built in code: what scrolls is in [page], and [pane]
// has the glass that floats over it (Stage.kt). After design/Phone.dc.html: the hello + suggestion cards, a run
// "island" with the live state, step lists, the approval card, the question card, settings on a sheet of glass, and the
// composer whose Send turns into Stop. Two modes: Talk reads replies aloud, Just do it never speaks.
// Anything sent or said while a task runs is queued and runs next. Approvals and questions also raise a notification when
// another app is in front.
class AssistantPanel(private val act: AppCompatActivity, private val page: Page, private val pane: Pane) {
    companion object { const val REQ_WAKE = 7005 }

    private val ui = Handler(Looper.getMainLooper())
    private val ctx = act.applicationContext
    private fun px(v: Int) = Gp.px(act, v)
    private fun color(id: Int) = Gp.color(act, id)

    private val list = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL; clipChildren = false; clipToPadding = false; setPadding(0, 0, 0, px(8)) }
    private val input = EditText(act, null, 0, R.style.Glass_Input_Bare)
    private val send = ImageButton(act, null, 0, R.style.Glass_Round_Send)
    /** The settings lie on a sheet over the page: [form] scrolls in it, and [settings] is what it holds. */
    private val sheet = GlassFrame(act).apply { glass.cut = Cut.SHEET; glass.radius = Gp.dp(act, 28f); visibility = View.GONE }
    private val form = Page(act)
    private val settings = LinearLayout(act).apply { orientation = LinearLayout.VERTICAL; clipChildren = false; clipToPadding = false; setPadding(px(20), px(12), px(20), px(20)) }
    private var open = false
    private val back = object : OnBackPressedCallback(false) { override fun handleOnBackPressed() = toggleSettings() }
    private val gear: View? = act.findViewById(R.id.headSettings)
    private val island = RunIsland()
    private val hello = object : LinearLayout(act) {
        init { orientation = VERTICAL; clipChildren = false }
        override fun onMeasure(w: Int, h: Int) {
            getChildAt(0)?.visibility = if (resources.configuration.screenHeightDp < 600) GONE else VISIBLE // where it is low, the ideas matter more than the ghost
            super.onMeasure(w, h)
        }
    }
    private val mark: ImageView? = act.findViewById(R.id.headMark)
    private var markFloat: Animator? = null

    // Live status for the header ("Ready · Gemini · model", "Working · step 3", "Waiting for you").
    var onStatus: () -> Unit = {}
    private var modeText = ""
    private var currentSteps: LinearLayout? = null

    private val ears = Ears(act, { heard(it) }, { on, partial -> renderMic(on, partial) }, { note(it) }, { MainActivity.front })
    private val mic = ImageButton(act, null, 0, R.style.Glass_Round)
    private val modes = GlassChoice(act)
    private val queue = GlassFrame(act)
    private val queueLine = Gp.text(act, R.style.Glass_Small)
    private val rows = HashMap<Int, StepRow>() // running steps by id
    private val cards = HashMap<Engine.Question, LinearLayout>()
    private var reply: EditText? = null // where the open question is answered
    private var wasRunning = false
    private val level = GlassChoice(act)
    private val levelNote = Gp.text(act, R.style.Glass_Small)
    private val wakeSwitch = switch("“Hey Ghost”")
    private val petSwitch = switch("Floating ghost")
    // Keep these above init: buildSettings() runs there, and a field declared below init is still null then.
    private val spokenSpin = Spinner(act)
    private val providerSpin = Spinner(act)
    private val keyField = EditText(act, null, 0, R.style.Glass_Input)
    private val modelField = EditText(act, null, 0, R.style.Glass_Input)
    // Which model. What counts is what stands in modelField; it shows only for a name that isn't in the list.
    private val modelSpin = Spinner(act)
    private val modelRows = ArrayAdapter<String>(act, R.layout.item_select, android.R.id.text1, ArrayList())
    private val modelNote = Gp.text(act, R.style.Glass_Small)
    private var models = emptyList<Models.Model>()
    private var typing = false
    private var asking: String? = null // the AI and key whose list is on its way or here
    private val askModels = Runnable { loadModels() }
    private val keyHint = Gp.text(act, R.style.Glass_Small)
    private var filledFor = ""
    // Only for Azure: whose resource, a yes for an address that isn't Microsoft's, and what the test message found.
    private val baseLabel = label("Address")
    private val baseField = EditText(act, null, 0, R.style.Glass_Input)
    private val modelLabel = label("Model")
    private val limitLabel = label("Stop Azure for the month at")
    private val limitSpin = Spinner(act)
    private val limitNote = Gp.text(act, R.style.Glass_Small)
    private val trust = CheckBox(act)
    private val verdict = Gp.text(act, R.style.Glass_Small)
    private val saveButton = Button(act, null, 0, R.style.Glass_Button_Primary)

    /** What stands in the fields and nowhere else. Android builds this screen anew when Night comes, when battery saver goes on and when the
     *  letters get larger, and nobody should have to type it again. It is handed over in memory only: a key or a password may be in it. */
    class Typed(val open: Boolean, val at: Int, val provider: String, val fields: List<String>, val asked: Engine.Question?, val reply: String)
    private val fields = listOf(baseField, keyField, modelField)

    fun typed() = Typed(open, form.scrollY, filledFor, fields.map { it.text.toString() }, Engine.question, reply?.text?.toString() ?: "")

    fun restore(t: Typed) {
        providerSpin.setSelection(AiClient.PROVIDERS.keys.indexOf(t.provider))
        fillFor(t.provider)
        for ((f, words) in fields.zip(t.fields)) f.setText(words)
        renderModels()
        if (t.open && !open) { toggleSettings(); form.doOnPreDraw { it.scrollTo(0, t.at) } }
        if (Engine.question === t.asked) reply?.setText(t.reply)
    }

    /** What is in the box and not sent yet. This may go through Android's hands, which keep it when the app has to go for want of memory. */
    var words: String
        get() = input.text.toString()
        set(t) { if (input.text.isEmpty()) { input.setText(t); input.setSelection(input.length()) } } // what just came back unsent is newer

    // The Engine's events, drawn as this tab's bubbles, steps and cards.
    private val face = object : Engine.Face {
        override fun user(text: String) = bubble(text, user = true)
        override fun answer(text: String, stopped: Boolean, failed: Boolean) {
            bubble(text, user = false)
            if (!wasRunning) return // an old message, shown again
            wasRunning = false
            if (stopped) island.finished("Stopped. Nothing more will happen.", "You stopped the task", null)
            else island.finished(if (failed) "Didn't finish" else "Done", if (Engine.steps == 1) "1 step" else "${Engine.steps} steps", if (failed) R.color.gp_danger else R.color.gp_success)
        }
        override fun note(text: String) = this@AssistantPanel.note(text)
        override fun giveBack(text: String) {
            input.setText(text)
            input.setSelection(text.length)
            if (Prefs.aiKey(ctx, Prefs.provider(ctx)).isEmpty() && !open) { toggleSettings(); tell("It needs a key first. Paste it here.", keyField) }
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
        override fun waiting(q: Engine.Question) {
            if (open) toggleSettings() // it would hide what is asked
            cards[q] = if (q.approval) approvalCard(q) else askCard(q)
        }
        override fun resolved(q: Engine.Question, answer: Any?) {
            val card = cards.remove(q) ?: return
            pane.asks = null
            reply = null
            resolve(card, if (q.approval) answer == true else null, if (answer == null) "Stopped" else if (!q.approval) "Answered" else if (answer == true) "Approved" else "Denied", q.text)
        }
        override fun cleared() {
            list.removeAllViews()
            currentSteps = null
            list.addView(hello)
            hello.visibility = View.VISIBLE
            page.toStart()
            if (!Engine.running) island.hide()
        }
        override fun changed() {
            val q = Engine.question
            if (Engine.running) {
                if (!wasRunning) { currentSteps = null; setMark(true) }
                wasRunning = true
                if (q != null) island.waiting(if (q.approval) "Approve or deny below" else "Answer the question below")
                else if (Engine.offline) island.working("Waiting for the internet", "Then it goes on where it was")
                else island.working("Working on it", if (Engine.steps > 0) "Step ${Engine.steps}" else "Starting…")
            } else setMark(false)
            queue.visibility = if (Engine.queue.isEmpty()) View.GONE else View.VISIBLE
            queueLine.text = "Next (${Engine.queue.size}): ${Engine.queue.joinToString(" · ")}  — tap to clear"
            renderModes()
            renderSend()
            onStatus()
        }
    }

    init {
        page.addView(list)

        // On top, the run island.
        pane.addView(FrameLayout(act).apply { clipChildren = false; addView(island.view, FrameLayout.LayoutParams(-1, -2)) })

        // At the bottom, one above the other: what comes next, the mode switch, the composer.
        queue.glass.cut = Cut.CHIP
        queue.glass.radius = Gp.dp(act, 20f)
        queue.glass.gives = true
        queue.isFocusable = true
        queue.setOnClickListener { Engine.clearQueue() }
        queueLine.maxLines = 2
        queueLine.ellipsize = android.text.TextUtils.TruncateAt.END
        queueLine.minHeight = px(48)
        queueLine.gravity = Gravity.CENTER_VERTICAL
        queueLine.setPadding(px(18), px(6), px(18), px(6))
        queue.addView(queueLine)
        queue.visibility = View.GONE
        modes.set("Talk", "Just do it")
        modes.glass.trim = px(5)
        for (t in modes.children) t.setPadding(px(24), t.paddingTop, px(24), t.paddingBottom)
        modes.onChoose = { Engine.instant = it == 1 }

        // Composer (.ph-composer): one glass capsule, field + mic + round Send. Its corners stay what they are for one line when it
        // grows, so that Send is always concentric with its end: 31dp less 7dp are the 24dp of a round button.
        val pill = GlassLayout(act).apply {
            gravity = Gravity.BOTTOM
            glass.radius = Gp.dp(act, 31f)
            minimumHeight = px(62)
            setPadding(px(20), px(7), px(7), px(7))
        }
        input.hint = "Ask Ghost-Prime…"
        input.imeOptions = EditorInfo.IME_ACTION_SEND
        input.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        input.setHorizontallyScrolling(false) // long tasks wrap, and Enter still sends
        input.maxLines = 5
        input.setOnEditorActionListener { _, id, _ -> if (id == EditorInfo.IME_ACTION_SEND) { onSend(); true } else false }
        input.addTextChangedListener(object : TextWatcher {
            override fun beforeTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun onTextChanged(s: CharSequence?, a: Int, b: Int, c: Int) {}
            override fun afterTextChanged(s: Editable?) = renderSend()
        })
        send.setOnClickListener { onSend() }
        pill.addView(input, LinearLayout.LayoutParams(0, -2, 1f))
        mic.setImageResource(R.drawable.ic_mic)
        mic.setOnClickListener { Ears.resume = null; Engine.hush(); ears.toggle() }
        for (b in listOf(mic, send)) pill.addView(b, LinearLayout.LayoutParams(px(48), px(48)).apply { marginStart = px(6) })
        pane.addView(LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            clipChildren = false
            addView(queue, LinearLayout.LayoutParams(-2, -2).apply { gravity = Gravity.CENTER_HORIZONTAL; bottomMargin = px(6) })
            addView(Foot(act).apply { addView(modes); addView(pill) }, LinearLayout.LayoutParams(-1, -2))
        })

        // Over both, the settings. They scroll inside the sheet and dissolve at its edges, on a layer of their own: straight on the glass
        // Android's fading edge would eat a dark hairline out of the round corners.
        form.isVerticalFadingEdgeEnabled = true
        form.setFadingEdgeLength(px(28))
        form.setLayerType(View.LAYER_TYPE_HARDWARE, null)
        form.addView(settings)
        sheet.addView(form)
        pane.addView(sheet)
        act.onBackPressedDispatcher.addCallback(act, back)

        Glass.settle(act) // it may have to go off, and then the settings and a line up here say so
        buildHello()
        buildSettings()
        Gp.alive(pane)
        updateMode()
        renderMic(false, "")
        setMark(false)
        Engine.attach(face)
        if (hello.visibility == View.VISIBLE) write(if (Prefs.aiKey(ctx, Prefs.provider(ctx)).isEmpty())
            "Open Settings (top right) and paste a Gemini (free), Claude or Azure API key to start. Ghost-Prime also needs the Accessibility switch from the Connection tab."
        else "Ask me to do something, or leave this app and tap the floating ghost: it works over every app.")
        if (Prefs.glassDied(ctx) == false) {
            Prefs.saveGlassDied(ctx, told = true)
            val words = "This app closed by itself twice while it was drawing its glass, so I turned Liquid glass off. You can try it again in Settings (top right)."
            if (list.childCount > 2) note(words) else write(words, 0) // the home screen is full without it: at its end nobody would see this
        }
    }

    // ---------- Modes, voice, queue ----------

    private fun renderModes() = modes.choose(if (Engine.instant) 1 else 0)

    private fun renderMic(on: Boolean, partial: String) {
        mic.setBackgroundResource(if (on) R.drawable.glass_primary else R.drawable.glass_button)
        mic.imageTintList = ColorStateList.valueOf(color(if (on) R.color.gp_text_on_accent else R.color.gp_text_1))
        mic.contentDescription = if (on) "Stop listening" else "Speak tasks"
        // The words go in the hint, not the field, so a half-typed message is never overwritten.
        input.hint = if (!on) "Ask Ghost-Prime…" else partial.ifEmpty { "Listening… say one task after another" }
        input.requestLayout() // or the box stays as high as the longest hint it has had
    }

    private fun heard(text: String) { if (!Engine.heard(text)) ears.cancel() }

    fun onMicPermission(granted: Boolean) {
        if (granted) ears.start() else note("Allow the microphone to speak tasks.")
    }

    fun stopListening() { if (Ears.resume === ears) Ears.resume = null; ears.cancel() }

    /** Its tab is open, or another one is. */
    fun front(on: Boolean) {
        if (on) return
        if (open) toggleSettings()
        stopListening() // the mic never stays on behind another tab
    }

    /** Once a second while the app is on screen. */
    fun tick() { if (open) renderLevel() } // battery saver came on, or it was too much for this phone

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
        Engine.offline -> "Waiting for the internet" to R.color.gp_warn
        Engine.running -> (if (Engine.steps > 0) "Working · step ${Engine.steps}" else "Working") to R.color.gp_accent
        Prefs.aiKey(ctx, Prefs.provider(ctx)).isEmpty() -> "Add an API key in Settings" to R.color.gp_warn
        !GhostAccessibilityService.isReady() -> "Turn on Accessibility" to R.color.gp_warn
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
        h.append("for\u00a0you?") // the line breaks before it, not in it
        h.setSpan(StyleSpan(Typeface.ITALIC), start, h.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        h.setSpan(ForegroundColorSpan(color(R.color.gp_accent_ink)), start, h.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        hello.addView(FrameLayout(act).apply {
            background = GlassDrawable(act, Gp.dp(act, 99f), GlassBody.HOT).apply { tint(color(R.color.gp_accent), .45f) }
            addView(ImageView(act).apply { setImageResource(R.drawable.ic_ghost) }, FrameLayout.LayoutParams(px(32), px(32), Gravity.CENTER))
        }, LinearLayout.LayoutParams(px(60), px(60)).apply { topMargin = px(6) })
        hello.addView(Gp.text(act, R.style.Ghost_Display, h), LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12) })
        val sub = SpannableStringBuilder("I tap, type and swipe through your apps while you watch. ")
        val b = sub.length
        sub.append("I ask before anything that buys, sends, posts, deletes or calls.")
        sub.setSpan(StyleSpan(Typeface.BOLD), b, sub.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        sub.setSpan(ForegroundColorSpan(color(R.color.gp_text_1)), b, sub.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        hello.addView(Gp.text(act, R.style.Ghost_Body_Muted, sub), LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })

        // Tapping a card only fills the composer; nothing runs until you press Send.
        val ideas = listOf(
            Triple(R.drawable.ic_search, "Find lo-fi music" to "YouTube · searches for you", "Open YouTube and search for lo-fi music"),
            Triple(R.drawable.ic_mail, "Read my newest email" to "Gmail · reads, doesn't send", "Open Gmail and tell me what my newest email says"),
            Triple(R.drawable.ic_history, "Set a 7:00 alarm" to "Clock · shows you first", "Open the Clock app and set an alarm for 7:00 tomorrow morning"),
            Triple(R.drawable.ic_shop, "Price-check headphones" to "Shopping · asks before buying", "Open the Amazon app and find the price of Sony WH-1000XM5 headphones"),
        )
        hello.addView(Grid(act).apply { for ((ic, words, prompt) in ideas) addView(ideaCard(ic, words.first, words.second, prompt)) },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(16) })
        list.addView(hello, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = px(6) })
    }

    private fun ideaCard(icon: Int, title: String, small: String, prompt: String) = LinearLayout(act).apply {
        orientation = LinearLayout.VERTICAL
        setBackgroundResource(R.drawable.glass_tile)
        foreground = ContextCompat.getDrawable(act, R.drawable.glass_focus)
        minimumHeight = px(116)
        setPadding(px(13), px(13), px(13), px(13))
        isClickable = true
        isFocusable = true
        contentDescription = "$title. $small"
        Glass.give(this)
        addView(FrameLayout(act).apply {
            setBackgroundResource(R.drawable.glass_icon)
            addView(Gp.icon(act, icon, 20, R.color.gp_accent_ink), FrameLayout.LayoutParams(px(20), px(20), Gravity.CENTER))
        }, LinearLayout.LayoutParams(px(38), px(38)))
        addView(View(act), LinearLayout.LayoutParams(1, 0, 1f))
        addView(Gp.text(act, R.style.Ghost_Body, title).apply { textSize = 14f; typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })
        addView(Gp.text(act, R.style.Glass_Small, small).apply { textSize = 11.5f }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(2) })
        setOnClickListener {
            input.setText(prompt)
            input.setSelection(prompt.length)
            input.requestFocus()
        }
    }

    // ---------- Settings ----------

    private fun buildSettings() {
        val ids = AiClient.PROVIDERS.keys.toList()
        // Not when the list is shown for the first time: what was typed must not go then.
        opens(providerSpin, AiClient.PROVIDERS.values.toList(), ids.indexOf(Prefs.provider(ctx))) { if (ids[it] != filledFor) fillFor(ids[it]) }
        secret(keyField)
        keyField.hint = "API key"
        baseField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_URI
        baseField.hint = "my-resource, or its whole address"
        modelField.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS // a name must not be "corrected"
        trust.setTextAppearance(R.style.Ghost_Body)
        trust.buttonTintList = ColorStateList.valueOf(color(R.color.gp_accent_ink))
        trust.minHeight = px(48)
        verdict.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        settings.addView(LinearLayout(act).apply {
            gravity = Gravity.CENTER_VERTICAL
            clipChildren = false
            addView(Gp.text(act, R.style.Ghost_Name, "Settings").apply { textSize = 26f }, LinearLayout.LayoutParams(0, -2, 1f))
            addView(ImageButton(act, null, 0, R.style.Glass_Round).apply {
                setImageResource(R.drawable.ic_close)
                contentDescription = "Close settings"
                setOnClickListener { toggleSettings() }
            }, LinearLayout.LayoutParams(px(48), px(48)).apply { marginEnd = px(-6) })
        })

        settings.addView(label("AI").apply { labelFor = providerSpin.id })
        settings.addView(providerSpin, LinearLayout.LayoutParams(-1, -2))
        settings.addView(baseLabel)
        settings.addView(baseField, LinearLayout.LayoutParams(-1, -2))
        settings.addView(label("API key"))
        settings.addView(keyField, LinearLayout.LayoutParams(-1, -2))
        settings.addView(keyHint, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) })
        settings.addView(modelLabel)
        opens(modelSpin, modelRows, 0, ::pickModel)
        settings.addView(modelSpin, LinearLayout.LayoutParams(-1, -2))
        settings.addView(modelNote, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6); bottomMargin = px(6) })
        settings.addView(modelField, LinearLayout.LayoutParams(-1, -2))
        keyField.doAfterTextChanged { settings.removeCallbacks(askModels); settings.postDelayed(askModels, 600) } // a pasted key: its list right away
        settings.addView(verdict, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })
        settings.addView(trust, LinearLayout.LayoutParams(-1, -2))
        saveButton.text = "Save"
        Gp.lead(saveButton, R.drawable.ic_done, 16)
        saveButton.setOnClickListener { save(ids[providerSpin.selectedItemPosition]) }
        settings.addView(saveButton, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) })
        opens(limitSpin, AzureMeter.LIMITS.map { if (it == 0L) "Never" else "${AzureMeter.words(it)} tokens" }, AzureMeter.LIMITS.indexOf(AzureMeter.limit(ctx))) { AzureMeter.saveLimit(ctx, AzureMeter.LIMITS[it]) }
        limitLabel.labelFor = limitSpin.id
        settings.addView(limitLabel)
        settings.addView(limitSpin, LinearLayout.LayoutParams(-1, -2))
        settings.addView(limitNote, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) })
        divide()

        // What it does shows at once: the sheet itself is of this glass.
        settings.addView(label("Liquid glass").apply { setPadding(0, px(8), 0, px(6)) })
        level.set("Auto", "Full", "Frosted", "Off")
        level.onChoose = { Glass.choose(ctx, Glass.WORDS[it]); renderLevel() }
        settings.addView(level, LinearLayout.LayoutParams(-1, -2))
        levelNote.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        settings.addView(levelNote, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) })

        divide()
        wakeSwitch.isChecked = Prefs.wake(ctx)
        wakeSwitch.setOnClickListener { setWake(wakeSwitch.isChecked) }
        settings.addView(wakeSwitch, LinearLayout.LayoutParams(-1, px(48)))
        settings.addView(Gp.text(act, R.style.Glass_Small, "Say it any time, also with the screen off or locked, wait for the buzz, then say what you want. It listens on this phone only, and uses extra battery."))
        divide()
        opens(spokenSpin, Spoken.TAGS.map { if (it.isEmpty()) "The phone's own (${Spoken.name(it)})" else Spoken.name(it) }, Spoken.TAGS.indexOf(Prefs.spoken(ctx))) { Prefs.saveSpoken(ctx, Spoken.TAGS[it]) }
        settings.addView(label("Language you speak").apply { labelFor = spokenSpin.id })
        settings.addView(spokenSpin, LinearLayout.LayoutParams(-1, -2))
        settings.addView(Gp.text(act, R.style.Glass_Small, "What the mic listens for, also after “Hey Ghost”, and what I answer in. I read answers aloud if this phone has a voice for that language."),
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) })
        divide()
        petSwitch.isChecked = Prefs.pet(ctx)
        petSwitch.setOnClickListener { Prefs.savePet(ctx, petSwitch.isChecked); GhostPet.refresh() }
        settings.addView(petSwitch, LinearLayout.LayoutParams(-1, px(48)))
        settings.addView(Gp.text(act, R.style.Glass_Small, "Sits on top of your other apps. Tap it to talk, hold it to draw on the screen, drag it anywhere. You can also call it from the quick settings tile, or by choosing Ghost-Prime as the phone's digital assistant app."))
        settings.addView(Button(act, null, 0, R.style.Glass_Button).apply {
            text = "Make Ghost-Prime the assistant app"
            setOnClickListener {
                runCatching { act.startActivity(android.content.Intent(android.provider.Settings.ACTION_VOICE_INPUT_SETTINGS)) }
                    .onFailure { tell("Open the phone's Settings and search for \"Digital assistant app\".", this) }
            }
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12) })
        fillFor(Prefs.provider(ctx))
        renderLevel()
    }

    private fun switch(words: String) = SwitchCompat(act).apply {
        text = words
        setTextAppearance(R.style.Ghost_Title)
        textSize = 16f
        setTrackResource(R.drawable.switch_track)
        setThumbResource(R.drawable.switch_thumb)
        switchMinWidth = px(54)
    }

    /** A hairline between two settings. */
    private fun divide() = settings.addView(View(act).apply { setBackgroundColor(color(R.color.gp_lg_line)) },
        LinearLayout.LayoutParams(-1, px(1)).apply { topMargin = px(16); bottomMargin = px(6) })

    /** Makes [s] a field that opens a list of [words]. Android calls [then] for the one it begins [at], too. */
    private fun opens(s: Spinner, words: List<String>, at: Int, then: (Int) -> Unit) = opens(s, ArrayAdapter(act, R.layout.item_select, android.R.id.text1, words), at, then)

    private fun opens(s: Spinner, rows: ArrayAdapter<String>, at: Int, then: (Int) -> Unit) {
        s.id = View.generateViewId() // so that its label can name it to a screen reader
        s.isSaveEnabled = false // what is picked is in the settings; for the AI, only after Save
        s.adapter = rows
        s.setSelection(at.coerceAtLeast(0))
        s.onItemSelectedListener = object : AdapterView.OnItemSelectedListener {
            override fun onItemSelected(p: AdapterView<*>?, v: View?, pos: Int, id: Long) = then(pos)
            override fun onNothingSelected(p: AdapterView<*>?) {}
        }
        s.setBackgroundResource(R.drawable.bg_select)
        s.setPopupBackgroundResource(R.drawable.glass_menu)
        s.setPadding(0, 0, px(34), 0)
        s.minimumHeight = px(48)
    }

    /** Dots instead of letters. Android would set the hint in a typewriter's letters then. */
    private fun secret(f: EditText) {
        f.inputType = InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD
        f.typeface = Typeface.DEFAULT
    }

    /** What Auto came to, or why the phone shows less than was picked. */
    private fun renderLevel() {
        val picked = Prefs.glass(ctx)
        val shown = listOf("Off", "Frosted", "Full")[Glass.tier.ordinal]
        level.choose(Glass.WORDS.indexOf(picked))
        val words = when (picked) {
            "full" -> if (Glass.tier == GlassTier.FULL) "The edges bend what is behind them, and the middle is frosted." else "Bent edges need Android 13 and graphics that can do it, so this phone shows: $shown."
            "frosted" -> if (Glass.tier == GlassTier.FROSTED) "Only frosted: less work for this phone." else "That needs Android 12, so this phone shows: $shown."
            "solid" -> if (Prefs.glassDied(ctx) == null) "Nothing shows through." else "Off, because the app closed by itself twice while it was drawing it. Pick another one to try it again."
            else -> "Auto draws what this phone keeps smooth. Right now: $shown" +
                if (Glass.tier == GlassTier.SOLID && act.getSystemService(android.os.PowerManager::class.java).isPowerSaveMode) ", because battery saver is on." else "."
        }
        if (levelNote.text.toString() != words) levelNote.text = words
    }

    private fun fillFor(p: String) {
        filledFor = p
        val azure = p == "azure"
        keyField.setText(Prefs.aiKey(ctx, p))
        modelField.setText(Prefs.aiModel(ctx, p))
        baseField.setText(Prefs.aiBase(ctx, p))
        baseLabel.visibility = if (azure) View.VISIBLE else View.GONE
        baseField.visibility = baseLabel.visibility
        modelLabel.text = if (azure) "Deployment" else "Model"
        modelField.hint = if (azure) "Its name in Azure, such as gpt-6-luna" else "The model's exact name"
        keyHint.text = AiClient.KEY_HINT[p]
        typing = false
        modelNote.text = if (azure) "The deployments you have used on this phone." else "The usual ones. With a key saved you see all that it can use."
        renderModels()
        if (open) askModels.run()
        trust.visibility = View.GONE
        verdict.visibility = View.GONE
        for (v in listOf(limitLabel, limitSpin, limitNote)) v.visibility = baseLabel.visibility
        limitSpin.setSelection(AzureMeter.LIMITS.indexOf(AzureMeter.limit(ctx)).coerceAtLeast(0))
        limitNote.text = "${AzureMeter.words(AzureMeter.used(ctx))} tokens used on this phone this month. Azure bills you for them, and its own budgets only send a warning. At the number you pick I stop asking it until next month, also in the middle of a task."
    }

    /** The list, with what stands in the field picked in it. */
    private fun renderModels() {
        val now = modelField.text.toString().trim()
        val list = Models.of(ctx, filledFor)
        models = if (typing || now.isEmpty() || list.any { it.id == now }) list else listOf(Models.Model(now, now)) + list
        val rows = models.map { it.words } + if (filledFor == "azure") "Another deployment…" else "Another model…"
        if (List(modelRows.count) { modelRows.getItem(it) } != rows) { modelRows.clear(); modelRows.addAll(rows) }
        val at = models.indexOfFirst { it.id == now }
        val written = typing || at < 0
        modelSpin.setSelection(if (written) models.size else at)
        modelSpin.visibility = if (models.isEmpty()) View.GONE else View.VISIBLE // Azure's first deployment: there is only its name to type
        modelNote.visibility = modelSpin.visibility
        modelField.visibility = if (written) View.VISIBLE else View.GONE
        modelLabel.labelFor = if (models.isEmpty()) View.NO_ID else modelSpin.id
    }

    /** Android calls this for what is picked already, too. */
    private fun pickModel(at: Int) {
        val now = modelField.text.toString().trim()
        val m = models.getOrNull(at)
        if (m == null) {
            if (typing || modelField.visibility == View.VISIBLE) return
            typing = true
            modelField.setText("")
            modelField.visibility = View.VISIBLE
            modelField.requestFocus()
            return
        }
        if (m.id == now && !typing) return
        typing = false
        modelField.setText(m.id)
        modelField.visibility = View.GONE
        // Nothing else to save, so it counts at once. Azure is asked first, and a new key comes with Save.
        val p = filledFor
        val key = Prefs.aiKey(ctx, p)
        if (p == "azure" || p != Prefs.provider(ctx) || key.isEmpty() || keyField.text.toString().trim() != key) return
        if (m.id == Prefs.aiModel(ctx, p)) return
        Prefs.saveModel(ctx, p, m.id)
        updateMode()
        tell("Saved. Your next message goes to ${m.words.substringBefore(" · ")}, as a new conversation.", null, R.color.gp_text_1)
    }

    /** Which models the key in the field can use, from the AI itself. */
    private fun loadModels() {
        val p = filledFor
        val key = keyField.text.toString().trim()
        if (!open || p == "azure" || key.length < 20 || !AiClient.canBeKey(key) || asking == "$p $key") return
        asking = "$p $key"
        Thread {
            val got = runCatching { Models.ask(ctx, p, key) }
            act.runOnUiThread {
                if (asking != "$p $key") return@runOnUiThread
                if (got.isFailure) asking = null // the next time the settings open it is asked again
                if (filledFor != p) return@runOnUiThread
                modelNote.text = got.fold({ "All that your key can use." }, { "I couldn't get the list for your key. ${it.message}" })
                renderModels()
            }
        }.start()
    }

    private fun save(p: String) {
        val key = keyField.text.toString().trim()
        val model = modelField.text.toString().trim()
        if (!AiClient.canBeKey(key)) return tell(AiClient.NOT_A_KEY, keyField)
        if (p == "azure" && (key.isNotEmpty() || Prefs.aiKey(ctx, p).isEmpty())) return saveAzure(key, model)
        Prefs.saveAi(ctx, p, key, model.ifEmpty { Models.first(p) }, if (key.isEmpty()) "" else Prefs.aiBase(ctx, p))
        if (key.isEmpty()) Models.forget(ctx, p)
        fillFor(p)
        saved(if (key.isEmpty()) "${AiClient.PROVIDERS[p]}: the key is gone from this phone." else "Saved. The key stays locked on this phone and is only sent to ${AiClient.PROVIDERS[p]}.")
    }

    private fun saved(words: String) {
        updateMode()
        if (open) toggleSettings()
        note(words)
        if (MainActivity.front) allowNotifications() // Azure can take its time, and you may have gone on to another app
    }

    /** Approvals wait behind a notification while the phone is locked. Android asks for that in a window of its own, so only while nothing runs:
     *  a task that is just beginning would find the question on its screen, and could answer it. */
    fun allowNotifications() { if (!Engine.running && Prefs.aiKey(ctx, Prefs.provider(ctx)).isNotEmpty()) Notifications.ensurePermission(act) }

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
                    Models.deployed(ctx, name, Prefs.aiBase(ctx, "azure") == at.base)
                    Prefs.saveAi(ctx, "azure", key, name, at.base)
                    baseField.setText(at.base)
                    typing = false
                    renderModels()
                    verdict.visibility = View.GONE
                    saved("Saved${if (busy == null) " and tested." else ". $busy"} The key stays locked on this phone and is only sent to ${at.host}.")
                }
            }
        }.start()
    }

    /** One line right under the field or the button it is about, or above Save when it is about all of them. */
    private fun tell(words: String, about: View?, colour: Int = R.color.gp_warn_ink) {
        val under = settings.indexOfChild(verdict) - 1
        if (settings.getChildAt(under) !== (about ?: modelField)) {
            settings.removeView(verdict)
            settings.addView(verdict, settings.indexOfChild(about ?: modelField) + 1)
        }
        verdict.text = words
        verdict.setTextColor(color(colour))
        verdict.visibility = View.VISIBLE
        (about as? EditText)?.requestFocus()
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
        if (!on) { WakeService.stop(ctx); return tell("Hey Ghost is off.", wakeSwitch, R.color.gp_text_1) }
        WakeService.startIfWanted(act)
        tell("Hey Ghost is on. Say \"Hey Ghost\", wait for the buzz, then say what you want.", wakeSwitch, R.color.gp_text_1)
        // Phones, Samsung ones above all, put background apps to sleep; this is the switch that stops it.
        val pm = act.getSystemService(android.os.PowerManager::class.java)
        if (!pm.isIgnoringBatteryOptimizations(act.packageName)) runCatching {
            act.startActivity(android.content.Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, android.net.Uri.parse("package:${act.packageName}")))
        }
    }

    fun onWakePermission(granted: Boolean) {
        if (granted) { if (!Prefs.wake(ctx)) setWake(true); return } // it was on before: MainActivity.onResume starts it
        Prefs.saveWake(ctx, false)
        wakeSwitch.isChecked = false
        "\"Hey Ghost\" is off: it needs the microphone.".let { if (open) tell(it, wakeSwitch) else note(it) }
    }

    fun toggleSettings() {
        open = !open
        back.isEnabled = open
        gear?.isSelected = open
        petSwitch.isChecked = Prefs.pet(ctx)
        wakeSwitch.isChecked = Prefs.wake(ctx) // the notification can switch it off too
        if (open) { renderLevel(); form.scrollTo(0, 0); askModels.run() }
        else WindowCompat.getInsetsController(act.window, pane).hide(WindowInsetsCompat.Type.ime())
        // It swells out of the button that opens it, and takes the place of what stands at the bottom. The page steps back.
        Glass.swell(sheet, open, .94f, 0f)
        val down = pane.down
        if (!open) down.visibility = View.VISIBLE
        down.animate().alpha(if (open) 0f else 1f).setDuration(if (open) 140 else 300).setInterpolator(Motion.easeOut)
            .withEndAction { if (open) down.visibility = View.INVISIBLE }.start()
        page.animate().alpha(if (open) .22f else 1f).setDuration(300).setInterpolator(Motion.easeOut).start()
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
        input.setText("") // comes back through giveBack when it can't run yet
        Engine.submit(text)
    }

    fun newChat() = Engine.newChat()

    // Send (accent circle, arrow up) turns into Stop (tinted squircle, square) while a task runs and
    // the box is empty; with text in it, it stays Send and queues. With nothing to send it sinks into the glass.
    private fun renderSend() {
        val running = Engine.running && input.text.isBlank()
        send.isEnabled = running || input.text.isNotBlank()
        val bg = if (running) R.drawable.glass_stop else R.drawable.glass_primary
        if (send.tag == bg) return
        send.tag = bg
        send.setBackgroundResource(bg)
        send.setImageResource(if (running) R.drawable.ic_stop else R.drawable.ic_send)
        send.imageTintList = ContextCompat.getColorStateList(act, if (running) R.color.text_button else R.color.text_button_primary)
        send.contentDescription = if (running) "Stop" else "Send"
        if (Motion.on()) {
            send.rotation = if (running) -90f else 0f
            send.scaleX = 0.6f; send.scaleY = 0.6f
            send.translationY = if (running) 0f else Gp.dp(act, 7f)
            send.animate().rotation(0f).scaleX(1f).scaleY(1f).translationY(0f).setDuration(420).setInterpolator(Glass.soft(act)).start()
        }
    }

    // ---------- Steps (.gp-steps / .gp-step is-run, is-done, is-fail) ----------

    private fun stepGroup(): LinearLayout {
        val g = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.glass_tile)
            setPadding(px(6), px(6), px(6), px(6))
        }
        g.addView(Gp.text(act, R.style.Glass_Small, "Steps on this phone").apply {
            textSize = 12f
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
            background = GlassDrawable(act, Gp.dp(act, 14f), GlassBody.HOT).apply { tint(color(R.color.gp_accent), .5f) }
        }
        private val st = FrameLayout(act)
        private val spinner = Gp.icon(act, R.drawable.ring_spin, 16, R.color.gp_accent).apply { imageTintList = null }
        private val spin: Animator?
        private val txt = Gp.text(act, R.style.Ghost_Body_Muted, label).apply {
            textSize = 14f
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO // the row says it, with how it went
        }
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
            if (err != null) col.addView(Gp.text(act, R.style.Glass_Small, err.take(140)).apply { textSize = 12.5f },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(3) })
            if (ok) Motion.pop(st) else { txt.setTextColor(color(R.color.gp_text_1)); Motion.shake(view) }
        }
    }

    // ---------- Approval card (.gp-approve) ----------

    /** Puts a card that wants an answer into the chat, in a box of its own: a ring turns on it, and the glass over the page draws itself
     *  again wherever the box of something that moves is. With the whole chat for a box that would be everywhere, all the time. */
    private fun ask(card: View) {
        val box = FrameLayout(act).apply { clipChildren = false; addView(card) }
        list.addView(box, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12); bottomMargin = px(6) })
        Gp.alive(card)
        Motion.cardIn(card)
        pane.asks = box
        page.toAll(box)
    }

    private fun approvalCard(q: Engine.Question): LinearLayout {
        val action = q.text
        val details = q.details
        currentSteps = null
        val c = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            background = GlassDrawable(act, Gp.dp(act, 26f), GlassBody.HOT).apply { tint(color(R.color.gp_accent), .6f) }
            setPadding(px(16), px(16), px(16), px(14))
        }
        c.foreground = GlowRing(act, Gp.dp(act, 26f)).also { it.start() }

        val head = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        head.addView(FrameLayout(act).apply {
            setBackgroundResource(R.drawable.glass_icon_hot)
            addView(Gp.icon(act, R.drawable.ic_approval, 21, R.color.gp_text_on_accent))
        }, LinearLayout.LayoutParams(px(40), px(40)))
        head.addView(LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            addView(Gp.text(act, R.style.Glass_Label, "Needs your approval"))
            addView(Gp.text(act, R.style.Ghost_Title, "Approve this action?").apply { textSize = 18f }, LinearLayout.LayoutParams(-2, -2).apply { topMargin = px(3) })
        }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(12) })
        c.addView(head)

        c.addView(LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.glass_well)
            setPadding(px(14), px(12), px(14), px(12))
            addView(Gp.text(act, R.style.Glass_Label, "Action"))
            addView(Gp.text(act, R.style.Ghost_Body, action).apply { textSize = 15.5f; typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(5) })
            if (details.isNotEmpty()) addView(Gp.text(act, R.style.Ghost_Body_Muted, details).apply { textSize = 14f },
                LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(6) })
        }, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) })

        val btns = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL }
        btns.addView(Button(act, null, 0, R.style.Glass_Button).apply {
            text = "Deny"
            minHeight = px(54)
            setOnClickListener { Engine.resolve(q, false) }
        }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginEnd = px(8) })
        btns.addView(Button(act, null, 0, R.style.Glass_Button_Primary).apply {
            text = "Approve"
            minHeight = px(54)
            Gp.lead(this, R.drawable.ic_done, 16)
            onYes { Engine.resolve(q, true) }
        }, LinearLayout.LayoutParams(0, -2, 1.35f))
        c.addView(btns, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(14) })
        c.addView(Gp.text(act, R.style.Glass_Small, "Nothing happens until you choose.").apply { gravity = Gravity.CENTER; textSize = 12.5f },
            LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })
        ask(c)
        return c
    }

    // ---------- Question card (.gp-ask) ----------

    private fun askCard(q: Engine.Question): LinearLayout {
        val question = q.text
        currentSteps = null
        val c = LinearLayout(act).apply {
            orientation = LinearLayout.VERTICAL
            background = GlassDrawable(act, Gp.dp(act, 26f), GlassBody.HOT).apply { tint(color(R.color.gp_accent), .3f) }
            setPadding(px(16), px(16), px(16), px(16))
        }
        c.addView(LinearLayout(act).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            addView(Gp.icon(act, R.drawable.ic_input, 16, R.color.gp_accent_ink), LinearLayout.LayoutParams(px(16), px(16)))
            addView(Gp.text(act, R.style.Glass_Label, "Ghost-Prime asks"), LinearLayout.LayoutParams(-2, -2).apply { marginStart = px(8) })
        })
        c.addView(Gp.text(act, R.style.Ghost_Body, question), LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(8) })
        val row = LinearLayout(act).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        val f = EditText(act, null, 0, R.style.Glass_Input).apply {
            hint = "Your answer"
            if (asksSecret(question)) secret(this)
        }
        reply = f
        row.addView(f, LinearLayout.LayoutParams(0, -2, 1f))
        row.addView(Button(act, null, 0, R.style.Glass_Button_Primary).apply {
            text = "Answer"
            setOnClickListener { f.text.toString().trim().takeIf { it.isNotEmpty() }?.let { Engine.resolve(q, it) } }
        }, LinearLayout.LayoutParams(-2, -2).apply { marginStart = px(8) })
        c.addView(row, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(12) })
        ask(c)
        return c
    }

    /** A card once answered collapses to one row (.gp-resolved): icon + verb + what. */
    private fun resolve(card: LinearLayout, ok: Boolean?, verb: String, what: String) {
        (card.foreground as? GlowRing)?.stop()
        card.foreground = null
        card.removeAllViews()
        card.orientation = LinearLayout.HORIZONTAL
        card.gravity = Gravity.CENTER_VERTICAL
        card.background = GlassDrawable(act, Gp.dp(act, 18f), GlassBody.TILE)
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
            // Your message (.gp-msg-user): a crimson drop, right-aligned.
            Gp.text(act, R.style.Ghost_Body, text).apply {
                background = ContextCompat.getDrawable(act, R.drawable.bg_bubble_user)
                setPadding(px(16), px(10), px(16), px(11))
                maxWidth = (minOf(act.resources.displayMetrics.widthPixels, px(680)) * 0.84).toInt()
                setTextIsSelectable(true)
            }
        } else {
            // The agent's answer (.gp-msg-agent): plain text under a small byline with the mark.
            LinearLayout(act).apply {
                orientation = LinearLayout.VERTICAL
                addView(Gp.text(act, R.style.Glass_Small, "Ghost-Prime").apply {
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

    private fun note(text: String) { write(text); scrollDown() }

    private fun write(text: String, at: Int = -1) {
        currentSteps = null
        val v = Gp.text(act, R.style.Glass_Small, text).apply { textSize = 13.5f; setPadding(0, px(8), 0, px(4)) }
        list.addView(v, at)
        Motion.enter(v)
    }

    private fun label(text: String) = Gp.text(act, R.style.Glass_Label, text).apply { setPadding(0, px(14), 0, px(6)) }

    private fun scrollDown() = page.toEnd()

    // ---------- Run island (.ph-island): the agent's live state above the conversation ----------

    /** A drop of glass that swells out of the head when a task starts, takes the colour of its state, and draws back when it is closed. */
    private inner class RunIsland {
        val view = GlassLayout(act).apply {
            gravity = Gravity.CENTER_VERTICAL
            glass.radius = Gp.dp(act, 32f)
            setPadding(px(12), px(8), px(8), px(8))
            minimumHeight = px(64)
            visibility = View.GONE
        }
        private val markBox = FrameLayout(act)
        private val orbit = Gp.icon(act, R.drawable.ring_orbit, 40, R.color.gp_accent).apply { imageTintList = null }
        private val islMark = ImageView(act)
        private val title = Gp.text(act, R.style.Ghost_Title, "").apply { textSize = 15f; maxLines = 2 }
        private val sub = Gp.text(act, R.style.Glass_Small, "").apply { textSize = 12.5f; maxLines = 2; ellipsize = android.text.TextUtils.TruncateAt.END }
        private val live = LiveDot(act)
        private val action = Button(act, null, 0, R.style.Glass_Button)
        private var orbitSpin: Animator? = null
        private var there = false

        init {
            markBox.addView(orbit)
            markBox.addView(islMark, FrameLayout.LayoutParams(px(24), px(24), Gravity.CENTER))
            view.addView(markBox, LinearLayout.LayoutParams(px(40), px(40)))
            view.addView(LinearLayout(act).apply {
                orientation = LinearLayout.VERTICAL
                addView(title)
                addView(sub, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(2) })
            }, LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(12); marginEnd = px(8) })
            view.addView(live, LinearLayout.LayoutParams(px(24), px(24)).apply { marginEnd = px(14) })
            view.addView(action, LinearLayout.LayoutParams(-2, -2))
            view.accessibilityLiveRegion = View.ACCESSIBILITY_LIVE_REGION_POLITE
        }

        /** Two lines and the state's colour. */
        private fun show(t: String, s: String, colour: Int?) {
            if (title.text.toString() != t) title.text = t
            if (sub.text.toString() != s) { sub.text = s; if (view.isShown) Motion.roll(sub) } // the steps count up
            view.glass.tint(colour?.let { Gp.light(act, it) })
            if (!there) Glass.swell(view, true)
            there = true
            pane.leaving = false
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
            show(t, s, R.color.gp_accent)
            if (live.visibility != View.GONE || action.tag != "stop") {
                live.live(false); live.visibility = View.GONE
                orbiting(true)
                markState(true)
                action.tag = "stop"
                action.text = "Stop"
                action.contentDescription = null
                action.setPadding(px(14), 0, px(14), 0)
                action.compoundDrawablePadding = px(5)
                action.visibility = View.VISIBLE
                Gp.lead(action, R.drawable.ic_stop, 18)
                action.setOnClickListener { Engine.stopAll() }
            }
        }

        fun waiting(s: String) {
            show("Waiting for you", s, R.color.gp_warn)
            orbiting(true)
            action.visibility = View.GONE
            action.tag = null
            live.visibility = View.VISIBLE
            live.tint(R.color.gp_warn)
            live.live(true)
        }

        fun finished(t: String, s: String, colour: Int?) {
            show(t, s, colour)
            orbiting(false)
            markState(false)
            live.live(false); live.visibility = View.GONE
            action.visibility = View.VISIBLE
            action.tag = "close"
            action.text = ""
            action.contentDescription = "Close"
            Gp.lead(action, R.drawable.ic_close, 18)
            action.compoundDrawablePadding = 0
            action.setPadding(px(15), 0, px(15), 0)
            action.setOnClickListener { hide() }
        }

        fun still() {
            orbiting(false)
            live.live(false)
        }

        fun hide() {
            still()
            there = false
            pane.leaving = true
            Glass.swell(view, false)
        }
    }
}
