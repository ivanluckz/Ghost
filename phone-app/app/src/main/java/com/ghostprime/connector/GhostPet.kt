package com.ghostprime.connector

import android.animation.ObjectAnimator
import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.RectF
import android.graphics.drawable.AnimatedVectorDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputMethodManager
import android.widget.Button
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import kotlin.math.abs
import kotlin.math.hypot

// The floating ghost: lives on top of every app. Tap it and it listens at once in a small card, no
// app opened; hold it to draw on the screen; drag it anywhere. While a task runs the card gets out
// of the way (the frame and caption show what happens) and a tap on the ghost brings it back.
// These are accessibility overlays, like Overlay: no permission beyond the Accessibility switch.
@SuppressLint("StaticFieldLeak") // cleared when the accessibility service stops
object GhostPet {
    private val ui = Handler(Looper.getMainLooper())
    private var pet: Pet? = null

    /** True when the ghost or its card can be on screen, so questions need no notification. */
    @Volatile var visible = false; private set

    fun refresh() { ui.post {
        val s = GhostAccessibilityService.instance
        val want = s != null && Prefs.pet(s) && !MainActivity.front
        if (pet?.let { it.service !== s || it.stale() } == true) { pet?.destroy(); pet = null }
        if (s != null && pet == null) pet = runCatching { Pet(s) }.getOrNull()
        pet?.show(want)
        visible = want && pet != null
    } }

    /** From the quick settings tile or the assistant gesture. False when the Accessibility switch is off. */
    fun summon(): Boolean {
        val s = GhostAccessibilityService.instance ?: return false
        ui.post {
            if (pet == null || pet?.service !== s) { pet?.destroy(); pet = Pet(s) }
            pet?.open(listen = true)
        }
        return true
    }

    /** The agent is about to touch here: hop aside, so the touch lands on the app and not on the ghost. */
    fun makeWay(x: Float, y: Float) {
        val p = pet ?: return
        if (!p.inTheWay(x, y)) return
        val done = java.util.concurrent.CountDownLatch(1)
        ui.post { p.dodge(x, y); done.countDown() }
        done.await(500, java.util.concurrent.TimeUnit.MILLISECONDS)
        Thread.sleep(80) // until the window manager has moved it
    }
}

private fun overlayParams(w: Int, h: Int, flags: Int) = WindowManager.LayoutParams(w, h, WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
    flags or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL, PixelFormat.TRANSLUCENT)

@SuppressLint("ClickableViewAccessibility", "ViewConstructor")
private class Pet(val service: GhostAccessibilityService) : Engine.Face {
    private val c: Context = ContextThemeWrapper(service, R.style.Theme_GhostConnector)
    private val wm = service.getSystemService(WindowManager::class.java)
    private val ui = Handler(Looper.getMainLooper())
    private fun px(v: Int) = Gp.px(c, v)
    private fun color(id: Int) = Gp.color(c, id)
    private val screen get() = wm.currentWindowMetrics.bounds
    private fun night() = service.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    private val builtFor = night()

    /** Views keep the colours they were made with, so after a Night/Day switch the ghost has to be made again:
     *  once nothing of it is in use, never in the middle of a sentence, a message or a drawing. */
    fun stale() = night() != builtFor && !cardUp && pen == null && input.text.isEmpty()

    // ---------- The ghost ----------

    private val size = px(68)
    private val body = ImageView(c).apply { val p = px(8); setPadding(p, p, p, p) }
    private val ghost = FrameLayout(c).apply { addView(body, FrameLayout.LayoutParams(-1, -1)); contentDescription = "Ghost-Prime. Tap to talk, hold to draw." }
    private val at = overlayParams(size, size, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN).apply {
        gravity = Gravity.TOP or Gravity.START
        // Measured from the very top of the screen, like the agent's taps. By default it starts below the
        // status bar: the ghost was lower than inTheWay() thought, and jumped when the bar came or went.
        fitInsetsTypes = 0
        layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
    }
    private var up = false
    private var bob: ObjectAnimator? = null
    private var glide: ValueAnimator? = null
    private val nap = Runnable { bob?.cancel(); bob = null; body.animate().alpha(.45f).scaleX(.82f).scaleY(.82f).setDuration(600).start() }

    // ---------- The card ----------

    private val title = Gp.text(c, R.style.Ghost_Title, "Ghost-Prime").apply { textSize = 15f; maxLines = 1 }
    private val words = Gp.text(c, R.style.Ghost_Body, "").apply { textSize = 15f; setTextIsSelectable(false) }
    private val scroll = object : ScrollView(c) {
        override fun onMeasure(w: Int, h: Int) = super.onMeasure(w, View.MeasureSpec.makeMeasureSpec(px(190), View.MeasureSpec.AT_MOST))
    }.apply { addView(words) }
    private val choices = LinearLayout(c).apply { orientation = LinearLayout.HORIZONTAL; visibility = View.GONE }
    private val input = EditText(c, null, 0, R.style.Ghost_Input_Bare)
    private val mic = round(R.drawable.ic_mic, "Speak") { Ears.resume = null; Engine.hush(); ears.toggle() }
    private val send = round(R.drawable.ic_send, "Send") { onSend() }
    private val modeBtn = Button(c, null, 0, R.style.Ghost_Chip).apply { textSize = 12.5f; setOnClickListener { Engine.instant = !Engine.instant } }
    private val card = object : LinearLayout(c) {
        // Up to Android 15. From 16 on Back is no longer a key press, see catchBack().
        override fun dispatchKeyEvent(e: KeyEvent): Boolean {
            if (e.keyCode == KeyEvent.KEYCODE_BACK) { if (e.action == KeyEvent.ACTION_UP) close(); return true }
            return super.dispatchKeyEvent(e)
        }
    }
    private val cardAt = overlayParams(-1, -2, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH).apply {
        gravity = Gravity.BOTTOM
        fitInsetsTypes = WindowInsets.Type.systemBars() or WindowInsets.Type.ime() // sits on top of the keyboard, not under it
    }
    private var cardUp = false
    private val autoClose = Runnable { if (!ears.on && Engine.question == null) close() }
    private val ears = Ears(service, { heard(it) }, { on, partial -> listening(on, partial) }, { say(it) }, { cardUp })
    private var pen: PenView? = null

    init {
        Engine.init(service)
        ghost.setOnTouchListener(Touch())
        buildCard()
        mood()
        Engine.attach(this)
    }

    fun show(on: Boolean) {
        if (on && !up) {
            val (sx, sy) = Prefs.petSpot(c)
            at.x = if (sx < .5f) 0 else screen.width() - size
            at.y = (sy * (screen.height() - size)).toInt()
            up = runCatching { wm.addView(ghost, at) }.isSuccess
            if (up) { mood(); alive() }
        } else if (!on && up) {
            close()
            closePen()
            bob?.cancel(); bob = null
            ui.removeCallbacks(nap)
            runCatching { wm.removeView(ghost) }
            up = false
            (body.drawable as? AnimatedVectorDrawable)?.stop()
        }
    }

    fun destroy() {
        show(false)
        close()
        Engine.detach(this)
        ears.destroy()
    }

    private fun mood() {
        val d = ContextCompat.getDrawable(c, if (Engine.running) R.drawable.avd_ghost_working else R.drawable.avd_ghost_idle)
        body.setImageDrawable(d)
        if (up && Motion.on()) (d as? AnimatedVectorDrawable)?.start()
    }

    // Awake and bobbing; it dozes off when nobody needs it: out of your face, and no battery spent.
    private fun alive() {
        ui.removeCallbacks(nap)
        body.animate().cancel()
        body.alpha = 1f; body.scaleX = 1f; body.scaleY = 1f
        if (Motion.on() && bob == null) bob = ObjectAnimator.ofFloat(body, View.TRANSLATION_Y, -Gp.dp(c, 3f), Gp.dp(c, 3f)).apply {
            duration = 1500; repeatCount = ValueAnimator.INFINITE; repeatMode = ValueAnimator.REVERSE; interpolator = Motion.easeIo; start()
        }
        if (!Engine.running) ui.postDelayed(nap, 12_000)
    }

    private fun hop() {
        if (!Motion.on()) return
        body.animate().translationYBy(-Gp.dp(c, 12f)).scaleX(1.12f).scaleY(1.12f).setDuration(140).withEndAction {
            body.animate().translationYBy(Gp.dp(c, 12f)).scaleX(1f).scaleY(1f).setDuration(260).setInterpolator(Motion.spring).start()
        }.start()
    }

    private fun move() { if (up) runCatching { wm.updateViewLayout(ghost, at) } }

    private fun glideTo(x: Int, y: Int) {
        glide?.cancel()
        val fx = at.x; val fy = at.y
        if (!Motion.on()) { at.x = x; at.y = y; move(); return }
        glide = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 260; interpolator = Motion.spring
            addUpdateListener { val k = it.animatedValue as Float; at.x = (fx + (x - fx) * k).toInt(); at.y = (fy + (y - fy) * k).toInt(); move() }
            start()
        }
    }

    // Read on the agent's thread; a stale answer only means one needless hop.
    fun inTheWay(x: Float, y: Float) = cardUp || pen != null || up && RectF(at.x - 12f, at.y - 12f, at.x + size + 12f, at.y + size + 12f).contains(x, y)

    fun dodge(x: Float, y: Float) {
        if (cardUp) close()
        closePen()
        glide?.cancel()
        if (abs(at.x + size / 2 - x) < size && abs(at.y + size / 2 - y) < size * 1.2f) {
            at.x = if (at.x < screen.width() / 2) screen.width() - size else 0
            move()
        }
    }

    private inner class Touch : View.OnTouchListener {
        private var dx = 0f; private var dy = 0f; private var ox = 0; private var oy = 0
        private var dragging = false
        private var held = false
        private val slop = ViewConfiguration.get(c).scaledTouchSlop
        private val hold = Runnable { held = true; ghost.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS); startPen() }

        override fun onTouch(v: View, e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    dx = e.rawX; dy = e.rawY; ox = at.x; oy = at.y; dragging = false; held = false
                    alive()
                    ui.postDelayed(hold, 450)
                }
                MotionEvent.ACTION_MOVE -> {
                    if (!dragging && !held && hypot(e.rawX - dx, e.rawY - dy) > slop) { dragging = true; glide?.cancel(); ui.removeCallbacks(hold) }
                    if (dragging) {
                        at.x = (ox + e.rawX - dx).toInt(); at.y = (oy + e.rawY - dy).toInt()
                        body.rotation = ((e.rawX - dx) / 12f).coerceIn(-18f, 18f)
                        move()
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    ui.removeCallbacks(hold)
                    body.animate().rotation(0f).setDuration(200).start()
                    if (dragging) {
                        val left = at.x + size / 2 < screen.width() / 2
                        val y = at.y.coerceIn(px(32), screen.height() - size - px(48))
                        glideTo(if (left) 0 else screen.width() - size, y)
                        Prefs.savePetSpot(c, if (left) 0f else 1f, y / (screen.height() - size).toFloat())
                    } else if (!held && e.actionMasked == MotionEvent.ACTION_UP) {
                        ghost.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                        if (cardUp) close() else open(listen = !Engine.running)
                    }
                }
            }
            return true
        }
    }

    // ---------- The card ----------

    private fun round(icon: Int, what: String, run: () -> Unit) = ImageButton(c).apply {
        setImageResource(icon)
        background = ContextCompat.getDrawable(c, R.drawable.bg_mic)
        scaleType = ImageView.ScaleType.FIT_CENTER
        val p = px(12); setPadding(p, p, p, p)
        contentDescription = what
        setOnClickListener { run() }
    }

    private fun small(icon: Int, what: String, run: () -> Unit) = ImageButton(c).apply {
        setImageResource(icon)
        imageTintList = ColorStateList.valueOf(color(R.color.gp_text_2))
        background = null
        scaleType = ImageView.ScaleType.FIT_CENTER
        val p = px(11); setPadding(p, p, p, p)
        contentDescription = what
        setOnClickListener { run() }
    }

    private fun buildCard() {
        val inner = LinearLayout(c).apply {
            orientation = LinearLayout.VERTICAL
            // The glass is see-through, and over a busy app its words mixed with the card's: back it with a solid one.
            background = android.graphics.drawable.LayerDrawable(arrayOf(
                android.graphics.drawable.GradientDrawable().apply { setColor(color(R.color.gp_bg_1)); cornerRadius = Gp.dp(c, 22f) },
                ContextCompat.getDrawable(c, R.drawable.bg_card)))
            setPadding(px(16), px(8), px(10), px(12))
        }
        val head = LinearLayout(c).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        head.addView(title, LinearLayout.LayoutParams(0, -2, 1f))
        head.addView(modeBtn, LinearLayout.LayoutParams(-2, px(38)))
        for (b in listOf(small(R.drawable.ic_pen, "Draw on the screen") { startPen() }, small(R.drawable.ic_open_app, "Open the app") { openApp() }, small(R.drawable.ic_close, "Close") { close() }))
            head.addView(b, LinearLayout.LayoutParams(px(42), px(42)))
        inner.addView(head)
        inner.addView(scroll, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(2); bottomMargin = px(8); marginEnd = px(6) })
        inner.addView(choices, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = px(8); marginEnd = px(6) })
        val row = LinearLayout(c).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL }
        input.hint = "Ask Ghost-Prime…"
        input.imeOptions = EditorInfo.IME_ACTION_SEND or EditorInfo.IME_FLAG_NO_FULLSCREEN
        input.inputType = android.text.InputType.TYPE_CLASS_TEXT or android.text.InputType.TYPE_TEXT_FLAG_CAP_SENTENCES
        input.setOnEditorActionListener { _, id, _ -> if (id == EditorInfo.IME_ACTION_SEND) { onSend(); true } else false }
        input.setOnTouchListener { _, e -> if (e.action == MotionEvent.ACTION_UP) typing(true); false }
        row.addView(input, LinearLayout.LayoutParams(0, -2, 1f))
        row.addView(mic, LinearLayout.LayoutParams(px(46), px(46)).apply { marginStart = px(6) })
        row.addView(send, LinearLayout.LayoutParams(px(46), px(46)).apply { marginStart = px(6) })
        inner.addView(row)
        card.setPadding(px(10), 0, px(10), px(10))
        card.addView(inner, LinearLayout.LayoutParams(-1, -2))
        card.setOnTouchListener { _, e -> if (e.action == MotionEvent.ACTION_OUTSIDE && Engine.question == null) close(); false }
    }

    fun open(listen: Boolean) {
        ui.removeCallbacks(autoClose)
        alive()
        if (!cardUp) {
            focusable(false)
            cardUp = runCatching { wm.addView(card, cardAt) }.isSuccess
            catchBack(true)
            if (Motion.on()) { card.alpha = 0f; card.translationY = Gp.dp(c, 40f); card.animate().alpha(1f).translationY(0f).setDuration(200).setInterpolator(Motion.easeOut).start() }
        }
        changed()
        if (listen && cardUp) {
            // With a laptop paired there is something to say even without a key: "… on my laptop".
            if (!Laptop.paired(c)) Engine.missing()?.let { say(it); return }
            Engine.hush()
            ears.start()
        }
    }

    fun close() {
        ui.removeCallbacks(autoClose)
        if (Ears.resume === ears) Ears.resume = null
        ears.cancel()
        if (!cardUp) return
        if (!Engine.running) dropSketch() // closed without asking: it must not tag along with a later question
        typing(false)
        catchBack(false)
        cardUp = false
        card.animate().cancel()
        runCatching { wm.removeViewImmediate(card) } // at once: the agent may be about to touch what's under it
        if (stale()) GhostPet.refresh()
    }

    @get:RequiresApi(33) private val onBack by lazy { OnBackInvokedCallback { close() } }

    /** Back closes the card while it has the focus, like any other window. Only while it is on screen: the callback belongs to its window. */
    private fun catchBack(on: Boolean) {
        if (Build.VERSION.SDK_INT < 33) return
        val back = card.findOnBackInvokedDispatcher() ?: return
        if (on) back.registerOnBackInvokedCallback(OnBackInvokedDispatcher.PRIORITY_DEFAULT, onBack)
        else back.unregisterOnBackInvokedCallback(onBack)
    }

    private fun focusable(on: Boolean) {
        val f = WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
        cardAt.flags = if (on) cardAt.flags and f.inv() else cardAt.flags or f
        // Android lifts an overlay like this one above the keyboard and the status bar, but not above the
        // Back / Home buttons: without this the card covered them.
        cardAt.y = if (on) 0 else wm.currentWindowMetrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.navigationBars()).bottom
        if (cardUp) runCatching { wm.updateViewLayout(card, cardAt) }
    }

    // Only takes the keyboard while you type: a focused card would hide the app from the agent.
    private fun typing(on: Boolean) {
        val imm = c.getSystemService(InputMethodManager::class.java)
        if (on) {
            ears.cancel()
            focusable(true)
            input.requestFocus()
            input.postDelayed({ imm.showSoftInput(input, 0) }, 120)
        } else {
            imm.hideSoftInputFromWindow(input.windowToken, 0)
            input.clearFocus()
            focusable(false)
        }
    }

    private fun onSend() {
        val t = input.text.toString().trim()
        if (t.isEmpty()) { if (Engine.running) Engine.stopAll(); return }
        input.setText("")
        typing(false)
        go(t)
    }

    private fun heard(t: String) { Ears.resume = null; ears.cancel(); go(t, spoken = true) }

    private fun go(t: String, spoken: Boolean = false) {
        if (if (spoken) Engine.heard(t) else Engine.submit(t)) { if (Engine.running && Engine.question == null) close() }
        else open(listen = false)
    }

    private fun listening(on: Boolean, partial: String) {
        mic.background = ContextCompat.getDrawable(c, if (on) R.drawable.bg_mic_on else R.drawable.bg_mic)
        if (on) say(partial.ifEmpty { if (Engine.sketch != null) "Ask about what you drew…" else "What can I do for you?" })
        else if (words.text.toString() in listOf("Ask about what you drew…", "What can I do for you?")) say("Tap the mic, or type.")
        title.text = status()
    }

    private fun say(t: String) { words.text = t; scroll.post { scroll.scrollTo(0, 0) } }

    private fun openApp() {
        close()
        service.startActivity(Intent(service, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
    }

    private fun status() = when {
        ears.on -> "Listening"
        Engine.question != null -> "Waiting for you"
        Engine.onLaptop -> "On your laptop" + if (Engine.queue.isEmpty()) "" else " · ${Engine.queue.size} next"
        Engine.running -> "Working · step ${Engine.steps}" + if (Engine.queue.isEmpty()) "" else " · ${Engine.queue.size} next"
        else -> "Ghost-Prime"
    }

    // ---------- Engine events ----------

    override fun answer(text: String, stopped: Boolean, failed: Boolean) {
        say(text)
        if (!up || stopped || pen != null) return // not over your drawing: the ghost has the answer when you tap it
        hop()
        // Just do it stays out of your way when all went well; an answer or a failure still shows.
        if (Engine.instant && !failed && text.trim().trimEnd('.').equals("done", true)) return
        open(listen = false)
        ui.postDelayed(autoClose, 6_000L + 55L * text.length.coerceAtMost(400))
    }

    override fun note(text: String) { say(text) }
    override fun giveBack(text: String) { input.setText(text); if (up) open(listen = false) }

    override fun waiting(q: Engine.Question) {
        say(if (q.details.isEmpty()) q.text else "${q.text}\n${q.details}")
        choices.removeAllViews()
        if (q.approval) {
            choices.visibility = View.VISIBLE
            choices.addView(Button(c, null, 0, R.style.Ghost_Button).apply { text = "Deny"; setOnClickListener { Engine.resolve(q, false) } }, LinearLayout.LayoutParams(0, px(48), 1f).apply { marginEnd = px(8) })
            choices.addView(Button(c, null, 0, R.style.Ghost_Button_Primary).apply { text = "Approve"; setOnClickListener { Engine.resolve(q, true) } }, LinearLayout.LayoutParams(0, px(48), 1.3f))
        }
        if (up) { closePen(); hop(); open(listen = false) } // it can't go on without you
    }

    override fun resolved(q: Engine.Question, answer: Any?) {
        choices.removeAllViews()
        choices.visibility = View.GONE
        close() // the agent goes on in the app underneath
    }

    override fun changed() {
        title.text = status()
        modeBtn.text = if (Engine.instant) "Just do it" else "Talk"
        if (Engine.sketch == null && Engine.question == null) { choices.removeAllViews(); choices.visibility = View.GONE } // the drawing's buttons go with it
        val stop = Engine.running
        send.setImageResource(if (stop) R.drawable.ic_stop else R.drawable.ic_send)
        send.contentDescription = if (stop) "Stop, or send what you typed" else "Send"
        if (ghost.tag != stop) { ghost.tag = stop; mood(); if (up) alive() }
    }

    override fun cleared() { say("New chat.") }

    // ---------- Pen ----------

    // What people circle things for, one tap each; or say anything else.
    private fun askAbout() {
        choices.removeAllViews()
        choices.visibility = View.VISIBLE
        val mine = java.util.Locale.getDefault().getDisplayLanguage(java.util.Locale.ENGLISH).ifEmpty { "English" }
        val asks = listOf("What is it?" to "What is this?", "Translate" to "Translate this into $mine.",
            if (Laptop.paired(c)) "On laptop" to "Open or look up this on my laptop." else "Search" to "Search the web for this.")
        for ((name, ask) in asks) choices.addView(Button(c, null, 0, R.style.Ghost_Button).apply {
            text = name; textSize = 13f; setPadding(0, 0, 0, 0); setOnClickListener { Ears.resume = null; ears.cancel(); go(ask) }
        }, LinearLayout.LayoutParams(0, px(44), 1f).apply { if (choices.childCount > 0) marginStart = px(6) })
    }

    private fun dropSketch() { Engine.sketch = null; changed() }

    private fun startPen() {
        if (pen != null) return
        close()
        val v = PenView(c, onDone = { p -> finishPen(p) }, onClose = { closePen() })
        val lp = overlayParams(-1, -1, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
        lp.fitInsetsTypes = 0 // the whole screen, status bar too
        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        if (runCatching { wm.addView(v, lp) }.isSuccess) { pen = v; ghost.visibility = View.INVISIBLE }
    }

    private fun closePen() {
        val p = pen ?: return
        runCatching { wm.removeView(p) }
        pen = null
        ghost.visibility = View.VISIBLE
        if (stale()) GhostPet.refresh()
    }

    // "Ask": a picture of the screen with the drawing on it, plus what lies under it, goes with your next words.
    private fun finishPen(p: PenView) {
        val area = p.area() ?: return closePen()
        p.hideTools()
        ui.postDelayed({
            Thread {
                val shot = runCatching { service.shot() }.getOrNull()
                ui.post { closePen() }
                // Android leaves an app out of the window list while the pen covers all of it.
                var under = ""
                for (i in 1..8) {
                    Thread.sleep(100)
                    under = runCatching { service.textIn(area) }.getOrDefault("")
                    if (under.isNotEmpty()) break
                }
                ui.post {
                    Engine.sketch = Sketch(shot?.data, under)
                    askAbout()
                    open(listen = true)
                }
            }.start()
        }, 120)
    }
}
