package com.ghostprime.connector

import android.annotation.SuppressLint
import android.content.Context
import android.content.res.ColorStateList
import android.graphics.RectF
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.text.LineBreaker
import android.text.InputType
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.inputmethod.EditorInfo
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import androidx.core.widget.doAfterTextChanged

/**
 * What the ghost opens into: a panel of glass with the last thing you said and what came of it, and under it the composer, a capsule of
 * its own. It shows things and says what was tapped. What happens then, and when it is on the screen at all, is up to GhostPet.kt.
 */
@SuppressLint("ViewConstructor", "ClickableViewAccessibility")
internal class PetCard(c: Context, private val tapped: Taps) : LinearLayout(c) {
    interface Taps {
        fun send()
        fun speak()
        fun type()
        fun draw()
        fun openApp()
        fun close()
        /** Next to it, on the app underneath, which got the tap as well. */
        fun outside()
        fun ask(words: String)
    }

    private fun px(v: Int) = Gp.px(context, v)
    private fun color(id: Int) = Gp.color(context, id)
    private fun row() = LinearLayout(context).apply { orientation = HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
    private fun column() = LinearLayout(context).apply { orientation = VERTICAL }
    private fun medium(t: TextView) = t.apply { typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL) }

    // ----- The panel -----

    private val title = Gp.text(c, R.style.Ghost_Title, "Ghost-Prime").apply { textSize = 15f; maxLines = 1; ellipsize = TextUtils.TruncateAt.END }
    private val head = row()
    private val mode = GlassChoice(c).apply { set("Talk", "Just do it"); glass.trim = px(5); onChoose = { Engine.instant = it == 1 } }
    /** The switch, and what else you can do from here. */
    private val tools = row()
    private val apart = View(c)
    private var wide = false
    private var space = resources.displayMetrics.widthPixels

    /** What you said, the steps of it that run now, and what came of it. */
    private val talk = column()
    private val you = Gp.text(c, R.style.Ghost_Body).apply {
        background = ContextCompat.getDrawable(c, R.drawable.bg_bubble_user)
        setPadding(px(14), px(10), px(14), px(11))
        maxLines = 4; ellipsize = TextUtils.TruncateAt.END
        maxWidth = px(290)
    }
    private val rows = column().apply { setBackgroundResource(R.drawable.glass_tile); px(6).let { setPadding(it, it, it, it) } }
    private val steps = ArrayList<Step>()
    private val wheels = Beat(c) { if (Motion.on()) for (s in steps) s.turn(it) else turns() }
    private val by = medium(Gp.text(c, R.style.Ghost_Small, "Ghost-Prime")).apply {
        textSize = 11.5f; setTextColor(color(R.color.gp_text_2)); gravity = Gravity.CENTER_VERTICAL; compoundDrawablePadding = px(6)
        val d = ContextCompat.getDrawable(c, R.drawable.ic_ghost)!!.mutate()
        d.setBounds(0, 0, px(14), px(14)); setCompoundDrawablesRelative(d, null, null, null)
    }
    private val answer = Gp.text(c, R.style.Ghost_Body)
    private val note = Gp.text(c, R.style.Ghost_Small).apply { textSize = 13.5f; setTextColor(color(R.color.gp_text_2)) }
    /** What you are saying now, or what it says to begin with. */
    private val live = Gp.text(c, R.style.Ghost_Title).apply { textSize = 19f; setLineSpacing(0f, 1.12f) }
    /** An approval or a question. */
    private val asked = column()

    private val scroll = object : ScrollView(c) {
        // As high as its words, up to a point: it lies over an app that is in use.
        override fun onMeasure(w: Int, h: Int) {
            val most = px(280)
            super.onMeasure(w, if (MeasureSpec.getMode(h) == MeasureSpec.EXACTLY && MeasureSpec.getSize(h) <= most) h
                else MeasureSpec.makeMeasureSpec(if (MeasureSpec.getMode(h) == MeasureSpec.UNSPECIFIED) most else minOf(most, MeasureSpec.getSize(h)), MeasureSpec.AT_MOST))
        }
    }.apply {
        isVerticalFadingEdgeEnabled = true; setFadingEdgeLength(px(14)); overScrollMode = OVER_SCROLL_NEVER
        setPaddingRelative(0, 0, px(10), 0); scrollBarStyle = SCROLLBARS_OUTSIDE_OVERLAY; scrollBarSize = px(3)
        verticalScrollbarThumbDrawable = GradientDrawable().apply { setColor(ColorUtils.setAlphaComponent(color(R.color.gp_text_2), 110)); cornerRadius = Gp.dp(c, 2f) }
    }
    private val choices = row().apply { visibility = GONE }
    private fun small() = Gp.text(context, R.style.Ghost_Small, "Nothing happens until you choose.").apply {
        textSize = 12.5f; setTextColor(color(R.color.gp_text_2)); gravity = Gravity.CENTER; breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED; visibility = GONE
    }
    private val small = small()

    private val panel = Cover(c, Gp.dp(c, 26f)).apply { orientation = VERTICAL; setPaddingRelative(px(16), px(4), px(6), px(10)) }

    // ----- The composer -----

    val input = EditText(c, null, 0, R.style.Ghost_Input_Bare).apply {
        setHintTextColor(color(R.color.gp_text_2))
        imeOptions = EditorInfo.IME_ACTION_SEND or EditorInfo.IME_FLAG_NO_FULLSCREEN
        setOnEditorActionListener { _, id, _ -> if (id == EditorInfo.IME_ACTION_SEND) { tapped.send(); true } else false }
        setOnTouchListener { _, e -> if (e.action == MotionEvent.ACTION_UP) tapped.type(); false }
        doAfterTextChanged { ready() }
    }
    private val mic = round(R.drawable.ic_mic, "Speak", R.drawable.glass_button, R.color.text_button) { tapped.speak() }
    private val send = round(R.drawable.ic_send, "Send", R.drawable.glass_primary, R.color.text_button_primary) { tapped.send() }
    private val composer = Cover(c, Gp.dp(c, 99f)).apply { gravity = Gravity.CENTER_VERTICAL; setPaddingRelative(px(20), px(5), px(5), px(5)) }

    init {
        orientation = VERTICAL
        clipToPadding = false; clipChildren = false // the shadows
        setPadding(px(10), px(8), px(10), px(10))

        head.addView(ImageView(c).apply { setImageResource(R.drawable.ic_ghost); importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO }, LayoutParams(px(22), px(22)))
        head.addView(title, LayoutParams(0, -2, 1f).apply { marginStart = px(9) })
        head.addView(icon(R.drawable.ic_close, "Close") { tapped.close() }, LayoutParams(px(48), px(48)))
        panel.addView(head, LayoutParams(-1, -2))

        tools.addView(mode, LayoutParams(-2, -2))
        tools.addView(apart, LayoutParams(0, 1, 1f))
        tools.addView(icon(R.drawable.ic_pen, "Draw on the screen") { tapped.draw() }, LayoutParams(px(48), px(48)))
        tools.addView(icon(R.drawable.ic_open_app, "Open the app") { tapped.openApp() }, LayoutParams(px(48), px(48)))

        talk.addView(you, LayoutParams(-2, -2).apply { gravity = Gravity.END; bottomMargin = px(10) })
        talk.addView(rows, LayoutParams(-1, -2).apply { bottomMargin = px(8) })
        talk.addView(by, LayoutParams(-2, -2).apply { bottomMargin = px(5) })
        talk.addView(answer, LayoutParams(-1, -2))
        talk.addView(note, LayoutParams(-1, -2))
        for (v in listOf(you, rows, by, answer, note)) v.visibility = GONE
        val words = column()
        for (v in listOf(talk, live, asked)) { words.addView(v, LayoutParams(-1, -2)); v.visibility = GONE }
        scroll.addView(words, FrameLayout.LayoutParams(-1, -2))
        // These two give way when the keyboard leaves too little room.
        panel.addView(scroll, LayoutParams(-1, -2, 1f).apply { topMargin = px(2); bottomMargin = px(8) })
        panel.addView(choices, LayoutParams(-1, -2).apply { topMargin = px(2); bottomMargin = px(6); marginEnd = px(10) })
        panel.addView(small, LayoutParams(-1, -2).apply { topMargin = px(2); bottomMargin = px(6); marginEnd = px(10) })
        addView(panel, LayoutParams(-1, -2, 1f))

        composer.addView(input, LayoutParams(0, -2, 1f))
        composer.addView(mic, LayoutParams(px(48), px(48)).apply { marginStart = px(4) })
        composer.addView(send, LayoutParams(px(48), px(48)).apply { marginStart = px(6) })
        addView(composer, LayoutParams(-1, -2).apply { topMargin = px(8) })

        setOnTouchListener { _, e -> if (e.action == MotionEvent.ACTION_OUTSIDE) tapped.outside(); false }
        lay(wide = false, space)
        asks(null)
        ready()
    }

    /** It gets [space] pixels from side to side. A phone on its side has room for the tools next to the title, and none to spare for a line of
     *  their own. */
    fun lay(wide: Boolean, space: Int) {
        this.wide = wide
        this.space = space
        squeeze()
        hint()
        apart.visibility = if (wide) GONE else VISIBLE
        val home = if (wide) head else panel
        if (tools.parent === home) return
        (tools.parent as? LinearLayout)?.removeView(tools)
        if (wide) head.addView(tools, 2, LayoutParams(-2, -2)) else panel.addView(tools, LayoutParams(-1, -2))
        if (open?.approval == true) asks(open) // its buttons are laid out another way
    }

    /** How wide the longest of these is on one line. */
    private fun longest(all: List<TextView>) = all.maxOf { it.paint.measureText(it.text.toString()) }

    /** With big letters on a narrow phone the switch gives way, or what is next to it would end up outside of the card. */
    private fun squeeze() {
        val names = List(mode.childCount) { mode.getChildAt(it) as TextView }
        val room = space - paddingLeft - paddingRight - panel.paddingLeft - panel.paddingRight - 2 * px(48)
        val spare = (room - mode.paddingLeft - mode.paddingRight) / names.size - longest(names)
        val side = (spare / 2).toInt().coerceIn(px(8), px(18))
        for (t in names) { t.setPadding(side, t.paddingTop, side, t.paddingBottom); t.breakStrategy = LineBreaker.BREAK_STRATEGY_BALANCED }
        mode.layoutParams = mode.layoutParams.apply { width = if (spare < 2 * side) room else -2 }
    }

    /** What the empty box says, or less where that would be cut off. */
    private fun hint() {
        val all = if (open?.approval == false) listOf("Your answer", "Answer") else listOf("Ask Ghost-Prime…", "Ask…")
        val room = space - paddingLeft - paddingRight - composer.paddingLeft - composer.paddingRight - input.paddingLeft - input.paddingRight - px(48 + 4 + 48 + 6)
        input.hint = all.firstOrNull { input.paint.measureText(it) <= room } ?: all.last()
    }

    private fun round(icon: Int, what: String, glass: Int, tint: Int, run: () -> Unit) = ImageButton(context).apply {
        setImageResource(icon)
        setBackgroundResource(glass)
        imageTintList = context.getColorStateList(tint)
        scaleType = ImageView.ScaleType.FIT_CENTER
        px(13).let { setPadding(it, it, it, it) }
        contentDescription = what
        Glass.give(this)
        setOnClickListener { run() }
    }

    private fun icon(icon: Int, what: String, run: () -> Unit) = ImageButton(context).apply {
        setImageResource(icon)
        imageTintList = ColorStateList.valueOf(color(R.color.gp_text_2))
        setBackgroundResource(R.drawable.fl_touch)
        scaleType = ImageView.ScaleType.FIT_CENTER
        setPadding(px(12), px(14), px(12), px(14))
        contentDescription = what
        setOnClickListener { run() }
    }

    private fun button(words: String, main: Boolean = false, run: () -> Unit) = Button(context, null, 0, if (main) R.style.Ghost_Button_Primary else R.style.Ghost_Button).apply {
        text = words
        setBackgroundResource(if (main) R.drawable.glass_primary else R.drawable.glass_button)
        Glass.give(this)
        setOnClickListener { run() }
    }

    /** Puts an icon right before the word of a wide button. By itself Android leaves it at the far end. */
    private fun lead(b: Button, icon: Int) {
        val d = ContextCompat.getDrawable(context, icon)!!.mutate()
        val s = px(16)
        d.setBounds(0, 0, s, s)
        b.setCompoundDrawablesRelative(d, null, null, null)
        b.addOnLayoutChangeListener { _, l, _, r, _, _, _, _, _ ->
            val x = ((r - l - s - b.compoundDrawablePadding - b.paint.measureText(b.text.toString())) / 2 - b.paddingStart).toInt() * if (layoutDirection == LAYOUT_DIRECTION_RTL) -1 else 1
            d.setBounds(x, 0, x + s, s)
        }
    }

    // Up to Android 15. From 16 on Back is no longer a key press, see Pet.catchBack().
    override fun dispatchKeyEvent(e: KeyEvent): Boolean {
        if (e.keyCode == KeyEvent.KEYCODE_BACK) { if (e.action == KeyEvent.ACTION_UP) tapped.close(); return true }
        return super.dispatchKeyEvent(e)
    }

    // ----- What is on it -----

    /** Where a piece of it is on the screen. */
    private fun place(v: View): RectF {
        val (x, y) = GhostPet.where(this)
        return RectF(v.left.toFloat(), v.top.toFloat(), v.right.toFloat(), v.bottom.toFloat()).apply { offset(x.toFloat(), y.toFloat()) }
    }

    /** The part that lies over the most. */
    fun lid() = place(panel)

    /** The glass on its way between the ghost and the card. */
    fun pour(ghost: () -> RectF, opens: Boolean, then: () -> Unit = {}) = Pour(ghost, place(panel), place(composer), panel.glass.radius, opens, then)

    /** One of three things: what was said, one line that matters now, or something you have to decide. */
    private fun front(v: View) {
        for (w in listOf(talk, live, asked)) w.visibility = if (w === v) VISIBLE else GONE
        turns()
        scroll.post { scroll.scrollTo(0, 0) }
    }

    private fun come(v: View) { v.visibility = VISIBLE; if (isShown) Motion.enter(v) }

    private var prompt = false
    /** A line by itself: what you are saying, or with [mine] false what it says to you. */
    fun live(words: String, mine: Boolean = false, prompt: Boolean = false) {
        this.prompt = prompt
        live.text = words
        live.setTextColor(color(if (mine || !prompt) R.color.gp_text_1 else R.color.gp_text_2))
        live.textSize = if (mine || prompt) 19f else 16f
        if (asked.visibility != VISIBLE) front(live)
    }

    /** It stopped listening. What it asked to begin with makes room for what was said before. */
    fun quiet() {
        if (!prompt) return
        prompt = false
        if (you.visibility == VISIBLE || answer.visibility == VISIBLE || note.visibility == VISIBLE) { if (asked.visibility != VISIBLE) front(talk) } else live("Tap the mic, or type.")
    }

    fun user(words: String) {
        clearSteps()
        for (v in listOf(by, answer, note)) v.visibility = GONE
        you.text = words; you.visibility = VISIBLE
        front(talk)
    }

    fun answer(words: String, steps: Int) {
        clearSteps()
        note.visibility = GONE
        by.text = if (steps > 0) "Ghost-Prime · $steps step${if (steps == 1) "" else "s"}" else "Ghost-Prime"
        answer.text = words
        by.visibility = VISIBLE; come(answer)
        front(talk)
    }

    fun note(words: String) {
        note.text = words
        note.setPadding(0, if (answer.visibility == VISIBLE || rows.visibility == VISIBLE) px(8) else 0, 0, px(2))
        come(note)
        if (asked.visibility != VISIBLE) front(talk)
    }

    fun cleared() {
        clearSteps()
        for (v in listOf(you, by, answer, note)) v.visibility = GONE
        live("New chat.")
    }

    // ----- Steps, as in the app -----

    private inner class Step(val id: Int, private val label: String) {
        val view = row().apply {
            gravity = Gravity.TOP; setPadding(px(10), px(7), px(10), px(7))
            background = GlassDrawable(context, Gp.dp(context, 14f), GlassBody.HOT).apply { tint(color(R.color.gp_accent), .5f) }
            contentDescription = "Running: $label"
        }
        private val st = FrameLayout(context)
        private val wheel = Gp.icon(context, R.drawable.ring_spin, 16, R.color.gp_accent).apply { imageTintList = null }
        private val what: TextView = Gp.text(context, R.style.Ghost_Body_Muted, label).apply {
            textSize = 14f; maxLines = 2; ellipsize = TextUtils.TruncateAt.END
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO // the row says it, with how it went
        }
        private val words = column().also { it.addView(what) }
        var over = false; private set

        init {
            st.addView(wheel)
            view.addView(st, LayoutParams(px(18), px(18)).apply { topMargin = px(1) })
            view.addView(words, LayoutParams(0, -2, 1f).apply { marginStart = px(10) })
        }

        /** Once round in .8 seconds. */
        fun turn(dt: Float) { if (!over) wheel.rotation = (wheel.rotation + 450 * dt) % 360 }

        fun finish(ok: Boolean, err: String?) {
            over = true
            st.removeAllViews()
            st.background = ContextCompat.getDrawable(context, if (ok) R.drawable.bg_st_done else R.drawable.bg_st_fail)
            st.addView(Gp.icon(context, if (ok) R.drawable.ic_done else R.drawable.ic_close, 11, if (ok) R.color.gp_success else R.color.gp_danger))
            view.background = null
            view.contentDescription = "${if (ok) "Done" else "Failed"}: $label"
            if (err != null) words.addView(Gp.text(context, R.style.Ghost_Small, err.take(140)).apply { textSize = 12.5f; setTextColor(color(R.color.gp_text_2)); maxLines = 2; ellipsize = TextUtils.TruncateAt.END })
            if (ok) Motion.pop(st) else { what.setTextColor(color(R.color.gp_text_1)); Motion.shake(view) }
        }
    }

    /** The last few are enough: the app has them all. */
    fun step(id: Int, label: String) {
        if (steps.size == 4) { steps.removeAt(0); rows.removeViewAt(0) }
        val s = Step(id, label)
        steps += s
        rows.addView(s.view)
        rows.visibility = VISIBLE
        turns()
        if (isShown) Motion.enter(s.view)
    }

    fun stepDone(id: Int, ok: Boolean, err: String?) { steps.firstOrNull { it.id == id }?.finish(ok, err); turns() }

    private fun clearSteps() {
        steps.clear()
        rows.removeAllViews(); rows.visibility = GONE
        turns()
    }

    /** The wheels of the steps that run turn while somebody can see them, and not behind a question. */
    private fun turns() { if (isAttachedToWindow && talk.visibility == VISIBLE && Motion.on() && steps.any { !it.over }) wheels.start() else wheels.stop() }
    override fun onAttachedToWindow() { super.onAttachedToWindow(); turns() }
    override fun onDetachedFromWindow() { wheels.stop(); super.onDetachedFromWindow() }

    // ----- Something to decide -----

    private var open: Engine.Question? = null

    /** Asks for an approval or an answer, or with null no more. */
    fun asks(q: Engine.Question?) {
        open = q
        panel.calls = q?.approval == true
        asked.removeAllViews()
        choices.removeAllViews(); choices.visibility = GONE; small.visibility = GONE
        val secret = q != null && !q.approval && Regex("password|code|pin|otp", RegexOption.IGNORE_CASE).containsMatchIn(q.text)
        input.inputType = InputType.TYPE_CLASS_TEXT or if (secret) InputType.TYPE_TEXT_VARIATION_PASSWORD else InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        input.typeface = Typeface.DEFAULT // Android sets passwords in a typewriter's letters, the hint too
        hint()
        if (q == null) { if (asked.visibility == VISIBLE) front(talk); return }
        if (q.approval) approval(q) else {
            asked.addView(row().apply {
                addView(Gp.icon(context, R.drawable.ic_input, 16, R.color.gp_accent_ink), LayoutParams(px(16), px(16)))
                addView(label("Ghost-Prime asks"), LayoutParams(-2, -2).apply { marginStart = px(8) })
            })
            asked.addView(Gp.text(context, R.style.Ghost_Body, q.text).apply { textSize = 16f }, LayoutParams(-1, -2).apply { topMargin = px(7) })
        }
        front(asked)
    }

    private fun label(words: String) = Gp.text(context, R.style.Ghost_Label, words).apply { setTextColor(color(R.color.gp_text_2)) }

    private fun approval(q: Engine.Question) {
        asked.addView(row().apply {
            addView(FrameLayout(context).apply {
                background = GlassDrawable(context, Gp.dp(context, 12f), GlassBody.ACCENT)
                addView(Gp.icon(context, R.drawable.ic_approval, 20, R.color.gp_text_on_accent))
            }, LayoutParams(px(38), px(38)))
            addView(column().apply {
                addView(label("Needs your approval"), LayoutParams(-2, -2))
                addView(Gp.text(context, R.style.Ghost_Title, "Approve this action?").apply { textSize = 17f }, LayoutParams(-2, -2).apply { topMargin = px(2) })
            }, LayoutParams(0, -2, 1f).apply { marginStart = px(12) })
        })
        asked.addView(column().apply {
            setBackgroundResource(R.drawable.glass_well)
            setPadding(px(14), px(11), px(14), px(12))
            addView(label("Action"))
            addView(medium(Gp.text(context, R.style.Ghost_Body, q.text)).apply { textSize = 15.5f }, LayoutParams(-1, -2).apply { topMargin = px(4) })
            if (q.details.isNotEmpty()) addView(Gp.text(context, R.style.Ghost_Body_Muted, q.details).apply { textSize = 14f }, LayoutParams(-1, -2).apply { topMargin = px(5) })
        }, LayoutParams(-1, -2).apply { topMargin = px(12) })
        val calm = if (wide) small() else small // on its side the phone needs that line for what it is about
        if (calm !== small) choices.addView(calm, LayoutParams(0, -2, 1f).apply { marginEnd = px(12) })
        choices.addView(button("Deny") { Engine.resolve(q, false) }, LayoutParams(0, px(52), 1f).apply { marginEnd = px(8) })
        val yes = button("Approve", main = true) { Engine.resolve(q, true) }
        lead(yes, R.drawable.ic_done)
        choices.addView(yes, LayoutParams(0, px(52), 1.35f))
        choices.visibility = VISIBLE; calm.visibility = VISIBLE
    }

    /** Answers for one tap, each with the words it stands for. */
    fun chips(all: List<Pair<String, String>>) {
        choices.removeAllViews()
        val names = all.map { (name, ask) -> button(name) { tapped.ask(ask) }.apply { textSize = 13.5f; maxLines = 1; setPadding(px(4), 0, px(4), 0); minWidth = 0; minimumWidth = 0 } }
        for (b in names) choices.addView(b, LayoutParams(0, px(48), 1f).apply { if (choices.childCount > 0) marginStart = px(6) })
        if (names.isNotEmpty()) { // one line each: with big letters on a narrow phone in smaller ones
            val k = ((space - paddingLeft - paddingRight - panel.paddingLeft - panel.paddingRight - px(10) - px(6) * (names.size - 1)) / names.size - px(10)) / longest(names)
            if (k < 1) for (b in names) b.setTextSize(TypedValue.COMPLEX_UNIT_PX, b.textSize * k)
        }
        choices.visibility = if (all.isEmpty()) GONE else VISIBLE
    }

    // ----- Its state -----

    private var running = false
    private var stops = false
    private var asking = false

    /** What goes on, in words, and in the glass itself: the piece that has something to do with it takes the accent. */
    fun state(words: String, running: Boolean, instant: Boolean, asks: Engine.Question?) {
        title.text = words
        asking = asks != null && !asks.approval
        this.running = running
        glow(panel, running && !asking)
        glow(composer, mic.isSelected || asking)
        mode.choose(if (instant) 1 else 0)
        ready()
    }

    private fun glow(piece: Cover, on: Boolean) { if (piece.tag != on) { piece.tag = on; piece.glass.tint(if (on) color(R.color.gp_accent) else null) } }

    /** While something runs and nothing is typed, Send is Stop. With nothing to send or to stop it sinks into the glass. */
    private fun ready() {
        val stop = running && input.text.isBlank()
        send.isEnabled = stop || input.text.isNotBlank()
        if (stop == stops) return
        stops = stop
        send.setBackgroundResource(if (stop) R.drawable.glass_stop else R.drawable.glass_primary)
        send.setImageResource(if (stop) R.drawable.ic_stop else R.drawable.ic_send)
        send.imageTintList = context.getColorStateList(if (stop) R.color.text_button else R.color.text_button_primary)
        send.contentDescription = if (stop) "Stop" else "Send"
        if (isShown) Motion.pop(send)
    }

    fun listening(on: Boolean) {
        if (mic.isSelected == on) return
        mic.isSelected = on
        mic.setBackgroundResource(if (on) R.drawable.glass_primary else R.drawable.glass_button)
        mic.imageTintList = context.getColorStateList(if (on) R.color.text_button_primary else R.color.text_button)
        glow(composer, on || asking)
    }
}
