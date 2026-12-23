package com.ghostprime.connector

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.content.res.Configuration
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.RectF
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.ContextThemeWrapper
import android.view.Gravity
import android.view.HapticFeedbackConstants
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.view.ViewTreeObserver
import android.view.WindowInsets
import android.view.WindowManager
import android.view.inputmethod.InputMethodManager
import android.widget.FrameLayout
import android.window.OnBackInvokedCallback
import android.window.OnBackInvokedDispatcher
import androidx.annotation.RequiresApi
import kotlin.math.abs
import kotlin.math.hypot

// The floating ghost: lives on top of every app. Tap it and it listens at once in a small card, no
// app opened; hold it to draw on the screen; drag it anywhere. While a task runs the card gets out
// of the way (the frame and caption show what happens) and a tap on the ghost brings it back.
// These are accessibility overlays, like Overlay: no permission beyond the Accessibility switch.
// What they look like is in Floating.kt (the ghost) and PetCard.kt (its card).
@SuppressLint("StaticFieldLeak") // cleared when the accessibility service stops
object GhostPet {
    private val ui = Handler(Looper.getMainLooper())
    private var pet: Pet? = null

    /** True when the ghost or its card can be on screen, so questions need no notification. */
    @Volatile var visible = false; private set

    private val again = { refresh() }

    fun refresh() { ui.post {
        val s = GhostAccessibilityService.instance
        if (s != null) Lock.watch(s, again) else Lock.forget(again)
        val shut = s != null && Lock.hides(s)
        val want = s != null && !shut && Prefs.pet(s) && !MainActivity.front && Overlay.stage == null // the app and the lock screen have a ghost of their own
        if (pet?.let { it.service !== s || it.stale() } == true) { pet?.destroy(); pet = null }
        if (s != null && pet == null) pet = runCatching { Pet(s) }.getOrNull()
        pet?.show(want, shut)
        visible = want && pet != null
        Overlay.follow()
    } }

    /** From the quick settings tile or the assistant gesture. False when the Accessibility switch is off. On a locked phone nothing comes. */
    fun summon(): Boolean {
        val s = GhostAccessibilityService.instance ?: return false
        ui.post {
            if (pet == null || pet?.service !== s) { pet?.destroy(); pet = Pet(s) }
            pet?.open(listen = true)
        }
        return true
    }

    /** What Ghost-Prime does now and how loud you are, for the light in its glass. Main thread only. */
    internal fun feels() { pet?.feels() }
    internal fun hears(level: Float) { pet?.hears(level) }

    /** Where a window of its own is. Only Android knows what it put under it, a keyboard or its buttons; the phone of the tests doesn't, so
     *  they say it here. */
    internal var where: (View) -> IntArray = { v -> IntArray(2).also { v.getLocationOnScreen(it) } }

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
private class Pet(val service: GhostAccessibilityService) : Engine.Face, PetCard.Taps {
    private val c: Context = ContextThemeWrapper(service, R.style.Theme_GhostConnector)
    private val wm = service.getSystemService(WindowManager::class.java)
    private val ui = Handler(Looper.getMainLooper())
    private fun px(v: Int) = Gp.px(c, v)
    private val screen get() = wm.currentWindowMetrics.bounds
    private fun night() = service.resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK
    private val builtFor = night()

    /** Views keep the colours they were made with, so after a Night/Day switch the ghost has to be made again:
     *  once nothing of it is in use, never in the middle of a sentence, a message or a drawing. */
    fun stale() = night() != builtFor && !cardUp && pen == null && card.input.text.isEmpty()

    // ---------- The ghost ----------

    private val size = px(68)
    private val drop = GhostDrop(c)
    private val ghost = FrameLayout(c).apply {
        addView(drop, FrameLayout.LayoutParams(-1, -1)); contentDescription = "Ghost-Prime. Tap to talk, hold to draw."
        systemGestureExclusionRects = listOf(Rect(0, 0, size, size)) // pulled away from the edge it must come along, and not go Back in the app underneath
    }
    private val at = overlayParams(size, size, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN).apply {
        gravity = Gravity.TOP or Gravity.START
        // Measured from the very top of the screen, like the agent's taps. By default it starts below the
        // status bar: the ghost was lower than inTheWay() thought, and jumped when the bar came or went.
        fitInsetsTypes = 0
        layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
    }
    private var up = false
    private var away = false // because the phone is locked
    private var missed: String? = null // an answer that came meanwhile
    private var placed = Rect() // the screen it was put on
    private var toX = 0; private var toY = 0 // where it goes, or is
    private var glide: ValueAnimator? = null
    private val touch = Touch()
    private val nap: Runnable = object : Runnable { override fun run() { if (cardUp || drop.mood != null) ui.postDelayed(this, 12_000) else drop.dozing = true } }

    // ---------- The card ----------

    private val card = PetCard(c, this)
    private val cardAt = overlayParams(-1, -2, WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH).apply {
        gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL
        fitInsetsTypes = WindowInsets.Type.systemBars() or WindowInsets.Type.ime() // sits on top of the keyboard, not under it
    }
    private var cardUp = false
    private val leave = Runnable { runCatching { wm.removeViewImmediate(card) } }
    private val autoClose = Runnable { if (!ears.on && Engine.question == null) close() }
    private val ears = Ears(service, { heard(it) }, { on, partial -> listening(on, partial) }, { say(it) }, { cardUp })
    private var pen: PenView? = null

    init {
        Engine.init(service)
        ghost.setOnTouchListener(touch)
        card.addOnLayoutChangeListener { _, _, t, _, b, _, ot, _, ob -> if (cardUp && b - t != ob - ot) ui.post(::settle) }
        Engine.attach(this)
    }

    fun show(on: Boolean, shut: Boolean = false) {
        if (shut) {
            if (!away) Engine.question?.let { Notifications.attention(service, it.text) } // its card can't be seen now
            away = true
            close(now = true) // also one that was called while the ghost is switched off
        }
        if (shut || pen?.area() == null && !Screen.on(c)) closePen() // in the light again, nobody would know why the screen takes no tap
        pen?.let { runCatching { wm.updateViewLayout(it, penAt()) } }
        if (on && (!up || placed != screen)) place() // the phone was turned, or folded open
        if (on && !up) {
            up = runCatching { wm.addView(ghost, at) }.isSuccess
            if (up) { feels(); alive() }
        } else if (!on && up) {
            close(now = true)
            closePen()
            glide?.cancel()
            ui.removeCallbacks(nap)
            runCatching { wm.removeView(ghost) }
            up = false
        }
        if (shut || !away || !up && !MainActivity.front) return
        away = false // the phone is yours again, and what waits for you comes by itself. The app shows it anyway.
        if (up) if (Engine.question != null) open(listen = false) else missed?.let { tell(it) }
        missed = null
    }

    fun destroy() {
        show(false)
        close(now = true)
        ui.removeCallbacks(nap); ui.removeCallbacks(leave); leave.run()
        Engine.detach(this)
        ears.destroy()
    }

    /** Puts it where it belongs, on the screen as it is now: its old place can lie outside of it. */
    private fun place() {
        placed = Rect(screen)
        spot()
        glide?.cancel()
        at.x = toX; at.y = toY
        drop.edge = side(toX)
        move()
        fit()
        if (cardUp) runCatching { wm.updateViewLayout(card, cardAt) }
    }

    /** It belongs where it was left. Only a card that lies over that place lifts it: on top of the card nothing of it is cut off, and a tap on
     *  it still closes the card. */
    private fun spot() {
        val (sx, sy) = Prefs.petSpot(c)
        toX = beside(left = sx < .5f)
        val own = free(toX, (sy * (screen.height() - size)).toInt())
        val lid = lid()
        toY = if (lid == null || lid.left > toX + size || lid.right < toX) own else minOf(own, maxOf(px(32), (lid.top - size).toInt() + px(3)))
    }

    /** How high the card reaches, while it is up. The caption at the top of the screen wants to know it too. */
    private fun lid() = (if (cardUp && card.isLaidOut) card.lid() else null).also { Overlay.lid(it?.top) }

    private fun side(x: Int) = if (x < screen.width() / 2 - size / 2) -1 else 1

    /** At the edge of the screen, or of the Back / Home buttons when they are on that side. */
    private fun beside(left: Boolean): Int {
        val bars = wm.currentWindowMetrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.navigationBars())
        return if (left) bars.left else screen.width() - bars.right - size
    }

    /** Clear of the bars above and below, and of a camera in the screen. */
    private fun free(x: Int, y: Int): Int {
        val top = px(32); val end = screen.height() - size - px(48)
        val spot = y.coerceIn(top, maxOf(top, end))
        val hole = wm.currentWindowMetrics.windowInsets.displayCutout?.boundingRects?.firstOrNull { Rect.intersects(it, Rect(x, spot, x + size, spot + size)) } ?: return spot
        return if (hole.bottom <= end) hole.bottom else hole.top - size
    }

    /** What goes on shows as light in its glass. A task on the laptop leaves this screen alone, so there is no frame round it, but the ghost works.
     *  One that waits for the internet, for hours perhaps, doesn't: then it rests. */
    fun feels() { drop.mood = Overlay.mood ?: if (busy) Overlay.Mood.WORKING else null }
    private val busy get() = Engine.running && !Engine.offline
    fun hears(level: Float) { drop.level = level }

    // Awake and breathing; it dozes off when nobody needs it: out of your face, and no battery spent.
    private fun alive() {
        ui.removeCallbacks(nap)
        drop.dozing = false
        ui.postDelayed(nap, 12_000)
    }

    private fun move() { if (up) runCatching { wm.updateViewLayout(ghost, at) } }

    /** Lets it glide to where it belongs. */
    private fun settle() {
        lid()
        if (!up || touch.dragging) return
        val ox = toX; val oy = toY
        spot()
        if (toX == ox && toY == oy && (glide?.isRunning == true || at.x == toX && at.y == toY)) return
        glide?.cancel()
        val x = toX; val y = toY; val fx = at.x; val fy = at.y
        val side = side(x)
        if (!Motion.on()) { at.x = x; at.y = y; move(); drop.edge = side; return }
        glide = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 460; interpolator = Glass.soft(c)
            var ox = fx; var oy = fy; var then = 0L
            addUpdateListener {
                val k = it.animatedValue as Float
                at.x = (fx + (x - fx) * k).toInt().coerceIn(minOf(fx, x - px(6)), maxOf(fx, x + px(6))); at.y = (fy + (y - fy) * k).toInt()
                move()
                val ms = it.currentPlayTime - then
                if (ms > 0) { drop.pull((at.x - ox) * 1000f / ms, (at.y - oy) * 1000f / ms); ox = at.x; oy = at.y; then += ms }
                if (k > .96f) drop.edge = side // it takes hold when it gets there
            }
            start()
        }
    }

    // Read on the agent's thread; a stale answer only means one needless hop. On its way it counts where it goes too.
    fun inTheWay(x: Float, y: Float) = card.isAttachedToWindow || pen != null || up && (covers(at.x, at.y, x, y) || covers(toX, toY, x, y))
    private fun covers(l: Int, t: Int, x: Float, y: Float) = x >= l - 12 && x < l + size + 12 && y >= t - 12 && y < t + size + 12

    fun dodge(x: Float, y: Float) {
        close(now = true)
        ui.removeCallbacks(leave); leave.run() // it may be on its way out
        closePen()
        glide?.cancel()
        if (abs(toX + size / 2 - x) < size && abs(toY + size / 2 - y) < size * 1.2f) toX = beside(left = toX >= screen.width() / 2)
        at.x = toX; at.y = toY
        drop.edge = side(toX)
        move()
    }

    private inner class Touch : View.OnTouchListener {
        private var dx = 0f; private var dy = 0f; private var ox = 0; private var oy = 0
        private var lx = 0f; private var ly = 0f; private var then = 0L // the last place, for how fast it goes
        var dragging = false; private set
        private var held = false
        private val slop = ViewConfiguration.get(c).scaledTouchSlop
        private val hold = Runnable { held = true; ghost.performHapticFeedback(HapticFeedbackConstants.LONG_PRESS); startPen() }

        override fun onTouch(v: View, e: MotionEvent): Boolean {
            when (e.actionMasked) {
                MotionEvent.ACTION_DOWN -> {
                    dx = e.rawX; dy = e.rawY; ox = at.x; oy = at.y; dragging = false; held = false
                    lx = dx; ly = dy; then = e.eventTime
                    alive()
                    ui.postDelayed(hold, 450)
                }
                MotionEvent.ACTION_MOVE -> {
                    if (!dragging && !held && hypot(e.rawX - dx, e.rawY - dy) > slop) { dragging = true; glide?.cancel(); drop.edge = 0; ui.removeCallbacks(hold) }
                    if (dragging) {
                        at.x = (ox + e.rawX - dx).toInt(); at.y = (oy + e.rawY - dy).toInt()
                        move()
                        val ms = e.eventTime - then
                        if (ms > 0) { drop.pull((e.rawX - lx) * 1000 / ms, (e.rawY - ly) * 1000 / ms); lx = e.rawX; ly = e.rawY; then = e.eventTime }
                    }
                }
                MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                    ui.removeCallbacks(hold)
                    if (dragging) {
                        dragging = false
                        val left = at.x + size / 2 < screen.width() / 2
                        Prefs.savePetSpot(c, if (left) 0f else 1f, free(beside(left), at.y) / (screen.height() - size).toFloat())
                        settle()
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

    fun open(listen: Boolean) {
        if (Lock.hides(c)) return GhostPet.refresh() // touched before it was gone
        ui.removeCallbacks(autoClose)
        alive()
        if (!cardUp) {
            ui.removeCallbacks(leave); leave.run() // it may be on its way out
            fit()
            focusable(false)
            cardUp = runCatching { wm.addView(card, cardAt) }.isSuccess
            catchBack(true)
            if (cardUp && Motion.on()) grow()
            else { card.animate().cancel(); card.alpha = 1f; card.translationY = 0f } // it had faded if animations were still on when it closed
        }
        changed()
        if (listen && cardUp) {
            // With a laptop paired there is something to say even without a key: "… on my laptop".
            if (!Laptop.paired(c)) Engine.missing()?.let { say(it); return }
            Engine.hush()
            ears.start()
        }
    }

    /** As wide as a hand can use. On a wide screen the rest is left out of the window, or it would swallow touches meant for the app. */
    private fun fit() {
        val wide = screen.width() > px(600)
        cardAt.width = if (wide) px(580) else -1
        val bars = wm.currentWindowMetrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.navigationBars())
        card.lay(wide, if (wide) cardAt.width else screen.width() - bars.left - bars.right)
    }

    /** Glass runs out of the ghost to where the card is, and the card comes up in it. */
    private fun grow() {
        card.animate().cancel()
        card.alpha = 0f; card.translationY = 0f
        card.viewTreeObserver.addOnPreDrawListener(object : ViewTreeObserver.OnPreDrawListener { // now it has a size and a place
            override fun onPreDraw(): Boolean {
                card.viewTreeObserver.removeOnPreDrawListener(this)
                ui.post(::settle)
                if (up && Overlay.pour(card.pour(::ball, opens = true))) card.animate().alpha(1f).setStartDelay(Pour.LANDS).setDuration(Pour.COMES).setInterpolator(Motion.easeOut).start()
                else {
                    card.translationY = Gp.dp(c, 40f)
                    card.animate().alpha(1f).translationY(0f).setStartDelay(0).setDuration(200).setInterpolator(Motion.easeOut).start()
                }
                return true
            }
        })
    }

    private fun ball() = drop.ball().apply { offset(at.x.toFloat(), at.y.toFloat()) }

    override fun close() = close(now = false)

    /** With [now] it is gone when this returns: the agent may be about to touch what's under it. Else it stays until the glass that runs back
     *  into the ghost lies over it. [flow]: whether that shows. */
    fun close(now: Boolean, flow: Boolean = !now) {
        ui.removeCallbacks(autoClose)
        if (Ears.resume === ears) Ears.resume = null
        ears.cancel()
        if (!cardUp) return
        if (!Engine.running) dropSketch() // closed without asking: it must not tag along with a later question
        typing(false)
        catchBack(false)
        cardUp = false
        card.animate().cancel()
        val back = flow && up && card.isLaidOut && Overlay.pour(card.pour(::ball, opens = false) { drop.hop(80f); settle() })
        ui.removeCallbacks(leave)
        if (back && !now) { card.animate().alpha(0f).setStartDelay(Pour.TAKES).setDuration(Pour.GOES).start(); ui.postDelayed(leave, Pour.TAKES + Pour.GOES) } else leave.run()
        if (back) spot() else settle() // home again
        if (stale()) GhostPet.refresh()
    }

    override fun outside() { if (Engine.question == null) close() }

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
        val input = card.input
        if (on) {
            ears.cancel()
            focusable(true)
            input.requestFocus()
            input.postDelayed({ imm.showSoftInput(input, 0) }, 120)
            ui.postDelayed(::settle, 700) // the keyboard lifts the card
        } else {
            imm.hideSoftInputFromWindow(input.windowToken, 0)
            input.clearFocus()
            focusable(false)
        }
    }

    override fun type() = typing(true)
    override fun speak() { Ears.resume = null; Engine.hush(); ears.toggle() }

    override fun send() {
        val t = card.input.text.toString().trim()
        if (t.isEmpty()) { if (Engine.running) Engine.stopAll(); return }
        card.input.setText("")
        typing(false)
        go(t)
    }

    private fun heard(t: String) { Ears.resume = null; ears.cancel(); go(t, spoken = true) }

    private fun go(t: String, spoken: Boolean = false) {
        if (if (spoken) Engine.heard(t) else Engine.submit(t)) { if (Engine.running && Engine.question == null) close() }
        else open(listen = false)
    }

    private fun listening(on: Boolean, partial: String) {
        card.listening(on)
        if (!on) card.quiet()
        else if (partial.isNotEmpty()) card.live(partial, mine = true)
        else card.live(if (Engine.sketch != null) "Ask about what you drew…" else "What can I do for you?", prompt = true)
        status()
    }

    private fun say(t: String) = card.live(t)

    override fun openApp() {
        close(now = true)
        service.startActivity(Intent(service, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
    }

    private fun status() {
        val next = if (Engine.queue.isEmpty()) "" else " · ${Engine.queue.size} next"
        val asks = Engine.question
        card.state(when {
            ears.on -> "Listening"
            asks != null -> "Waiting for you$next"
            Engine.offline -> "Waiting for the internet$next"
            Engine.onLaptop -> "On your laptop$next"
            Engine.running -> "Working · step ${Engine.steps}$next"
            else -> "Ghost-Prime"
        }, Engine.running, Engine.instant, asks)
    }

    // ---------- Engine events ----------

    override fun user(text: String) = card.user(text)

    override fun answer(text: String, stopped: Boolean, failed: Boolean) {
        card.answer(text, Engine.steps)
        // Just do it stays out of your way when all went well; an answer or a failure still shows.
        val quiet = stopped || Engine.instant && !failed && text.trim().trimEnd('.').equals("done", true)
        if (away && !quiet) missed = text
        if (!up || stopped) return
        drop.done(!failed)
        if (pen != null) return // not over your drawing: the ghost has the answer when you tap it
        drop.hop()
        if (!quiet) tell(text)
    }

    private fun tell(text: String) { open(listen = false); ui.postDelayed(autoClose, 6_000L + 55L * text.length.coerceAtMost(400)) }

    override fun note(text: String) = card.note(text)
    override fun giveBack(text: String) { card.input.setText(text); if (up) open(listen = false) }
    override fun step(id: Int, label: String) = card.step(id, label)
    override fun stepDone(id: Int, ok: Boolean, err: String?) = card.stepDone(id, ok, err)

    override fun waiting(q: Engine.Question) {
        card.asks(q)
        if (up) { closePen(); drop.hop(); open(listen = false) } // it can't go on without you
    }

    override fun resolved(q: Engine.Question, answer: Any?) {
        card.asks(null)
        close(now = true, flow = true) // the agent goes on in the app underneath
    }

    override fun changed() {
        status()
        if (Engine.sketch == null && Engine.question == null) card.chips(emptyList()) // the drawing's buttons go with it
        feels()
        if (ghost.tag != busy) { ghost.tag = busy; if (up) alive() }
    }

    override fun cleared() = card.cleared()

    // ---------- Pen ----------

    // What people circle things for, one tap each; or say anything else.
    private fun askAbout() {
        val mine = Spoken.name(c)
        card.chips(listOf("What is it?" to "What is this?", "Translate" to "Translate this into $mine.",
            if (Laptop.paired(c)) "On laptop" to "Open or look up this on my laptop." else "Search" to "Search the web for this."))
    }

    override fun ask(words: String) { Ears.resume = null; ears.cancel(); go(words) }

    private fun dropSketch() { Engine.sketch = null; changed() }

    override fun draw() = startPen()

    private fun startPen() {
        if (pen != null) return
        if (Lock.hides(c)) return GhostPet.refresh()
        close(now = true)
        val v = PenView(c, onDone = { p -> finishPen(p) }, onClose = { closePen() })
        if (runCatching { wm.addView(v, penAt()) }.isSuccess) { pen = v; ghost.visibility = View.INVISIBLE }
    }

    /** The whole screen, status bar too, but not the Back / Home buttons: under this window they would only take ink. It is measured here, because
     *  Android doesn't keep an overlay that lies above them clear of them, nor tell it where they are (looked up in 12 to 16). */
    private fun penAt(): WindowManager.LayoutParams {
        val bars = wm.currentWindowMetrics.windowInsets.getInsetsIgnoringVisibility(WindowInsets.Type.navigationBars())
        val lp = overlayParams(screen.width() - bars.left - bars.right, screen.height() - bars.bottom,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS)
        lp.gravity = Gravity.TOP or Gravity.START
        lp.x = bars.left
        lp.fitInsetsTypes = 0
        lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
        return lp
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
                    if (Lock.hides(c)) return@post
                    Engine.sketch = Sketch(shot?.data, under)
                    askAbout()
                    open(listen = true)
                }
            }.start()
        }, 120)
    }
}
