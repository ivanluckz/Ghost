package dev.blaise.leonis.mochi.voice

import android.accessibilityservice.AccessibilityService
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import dev.blaise.leonis.control.PhoneControl
import dev.blaise.leonis.control.ScreenWatch
import dev.blaise.leonis.mochi.MochiBitmaps
import dev.blaise.leonis.mochi.MochiFrame
import dev.blaise.leonis.mochi.MochiService
import dev.blaise.leonis.mochi.SkyState
import dev.blaise.leonis.mochi.brain.MochiGate
import dev.blaise.leonis.mochi.brain.PhoneJobs
import dev.blaise.leonis.mochi.brain.ScreenJobs
import dev.blaise.leonis.mochi.sheet.Conversation
import dev.blaise.leonis.mochi.sheet.Item
import dev.blaise.leonis.mochi.sheet.VoiceIn
import dev.blaise.leonis.mochi.sheet.VoiceOut
import dev.blaise.leonis.remote.SystemKey
import dev.blaise.mochi.Mood
import dev.blaise.mochi.MoodAnimator
import dev.blaise.mochi.brain.Risk
import dev.blaise.mochi.brain.ScreenText
import dev.blaise.mochi.brain.ToolCall
import dev.blaise.mochi.voice.Command
import dev.blaise.mochi.voice.Commands
import dev.blaise.mochi.voice.Dir
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import java.util.concurrent.Executors

/**
 * Voice control (Plan 5, after Google Voice Access): Mochi listens for commands and works the phone
 * through the accessibility service. Lives in MochiService. Only runs with Mochi's screen switch on
 * and the service connected, never with the screen off, and stops after a minute without a command.
 * Taps that the screen jobs would ask about are confirmed by voice ("say yes or no").
 */
class VoiceControl(private val context: Context) {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor { r -> Thread(r, "mochi-voice").apply { isDaemon = true } }
    private val wm = context.getSystemService(WindowManager::class.java)
    private val gate = MochiGate(context)
    private val screen = ScreenJobs(context, { PhoneControl.service }, gate)
    private val jobs = PhoneJobs(context, screen)
    /** Made when voice control starts and released when it ends: no speech engine bound the rest of the time. */
    private var voiceOut: VoiceOut? = null
    private var voiceIn: VoiceIn? = null

    @Volatile var active = false
        private set
    /** Bumped on every start and stop: anything queued for an older session is dropped. */
    @Volatile private var session = 0
    private var startedMs = 0L
    private var lastCommandMs = 0L
    private var errors = 0

    /** A "Shall I…?" waiting for yes or no: for this session only, and only for [PENDING_MS]. */
    private class Pending(val label: String, val args: JsonObject, val action: String, val session: Int, val atMs: Long)
    private var pending: Pending? = null
    /** The person asked for numbers (they come back after each action, once the screen settles). */
    @Volatile private var wantBadges = false
    @Volatile private var doomscrolling = false

    /** Test hook (adb only): phrases arrive by broadcast instead of the mic. */
    private var noMic = false

    private var pill: LinearLayout? = null
    private var pillText: TextView? = null
    private var badges: Badges? = null

    fun setOn(on: Boolean) { if (on) start() else if (active) stop("Voice control is off.") }
    fun toggle() = setOn(!active)

    private fun out(): VoiceOut = voiceOut ?: VoiceOut(context) { true }.also { voiceOut = it }
    private fun now() = System.currentTimeMillis()

    fun start(testOnly: Boolean = false) {
        if (active) return
        gate.refusal()?.let { out().speak(it, force = true); return }
        session++; pending = null; wantBadges = false
        active = true; noMic = testOnly; errors = 0
        startedMs = now(); lastCommandMs = now()
        showPill()
        // Never listen unseen: no pill (no overlay permission), no voice control.
        if (pill == null) { active = false; out().speak("Voice control needs Display over other apps for Spectre, so you can always see when I'm listening.", force = true); return }
        if (!testOnly && !MochiService.micOn(context)) {
            stop("I can't use the microphone from here. Open Spectre and start voice control from the Mochi tab.")
            return
        }
        activeFlow.value = true
        if (testOnly) listen() else say("Voice control is on. Say a command, like scroll down or tap Send.") { listen() }
    }

    /** Ends voice control: the mic, the overlays, the speech. Safe to call twice and from the screen-off receiver. */
    fun stop(why: String? = null) {
        val was = active || pill != null
        active = false; noMic = false; pending = null; wantBadges = false; doomscrolling = false; session++
        main.removeCallbacksAndMessages(null)
        voiceIn?.stop(); voiceIn = null
        hideBadges(); hidePill()
        activeFlow.value = false
        MochiService.micOff(context)
        if (!was) return
        MochiService.mood(Mood.IDLE)
        val vo = voiceOut ?: return
        if (why != null) { vo.onDone = { main.post { if (!active) releaseVoice() } }; if (!vo.speak(why, force = true)) releaseVoice() } else releaseVoice()
    }

    private fun releaseVoice() { voiceOut?.shutdown(); voiceOut = null }

    fun shutdown() { stop(); releaseVoice(); worker.shutdownNow() }

    /** The adb test hook (MochiService, debuggable builds only): act as if [text] was heard. */
    fun testPhrase(text: String) {
        if (!active) start(testOnly = true)
        if (!active) return
        status("“$text”"); act(text)
    }

    private fun listen() {
        if (!active) return
        if (!context.getSystemService(PowerManager::class.java).isInteractive) { stop(); return }
        gate.refusal()?.let { stop(it); return }   // the screen switch or the service went off meanwhile
        if (now() - startedMs > MAX_SESSION_MS) { stop("Voice control is off after a quarter of an hour. Start it again any time."); return }
        if (now() - lastCommandMs > IDLE_MS) { stop("Voice control is off: no commands for a minute."); return }
        status("Listening · say a command")
        MochiService.mood(Mood.LISTENING)
        if (noMic) return
        val vi = voiceIn ?: VoiceIn(
            context,
            onLevel = {},
            onPartial = { status("“$it”") },
            onFinal = { heard -> errors = 0; status("“$heard”"); act(heard) },
            onError = { msg ->
                if (!active) return@VoiceIn
                if (++errors >= 3) stop("Voice control stopped: ${msg.replaceFirstChar { it.lowercase() }}")
                else main.postDelayed({ listen() }, 700)
            },
            onSilence = { if (active) main.postDelayed({ listen() }, 250) },
        ).also { voiceIn = it }
        vi.start()
    }

    private fun act(heard: String) {
        val cmd = Commands.parse(heard)
        // A waiting "Shall I…?" takes yes or no first; anything else drops it and is handled as new.
        pending?.let { p ->
            pending = null
            if (p.session == session && now() - p.atMs < PENDING_MS) when (cmd) {
                Command.Yes -> { lastCommandMs = now(); work("${when (p.action) { "long" -> "Long press"; "double" -> "Double tap"; else -> "Tapping" }} “${p.label}”") { confirmed(p) }; return }
                Command.No -> { say("Okay, I won't.") { listen() }; return }
                else -> {}
            }
        }
        // Free questions need "Mochi, …": a TV or a conversation nearby never reaches the model.
        val addressed = Commands.addressed(heard)
        if (cmd !is Command.Other || addressed) lastCommandMs = now()
        when (cmd) {
            Command.StopListening -> stop("Voice control is off.")
            Command.Yes -> say("There's nothing to confirm.") { listen() }
            Command.No -> if (heard.trim().trimEnd('.', '!').equals("stop", true)) stop("Voice control is off.") else say("There's nothing to confirm.") { listen() }
            Command.ShowNumbers -> { wantBadges = true; work("Numbering the screen") { read(); main.post { showBadges() }; null } }
            Command.HideNumbers -> { wantBadges = false; hideBadges(); listen() }
            Command.ReadScreen -> work("Reading") { readAloudText() }
            Command.Back -> work("Back") { key(SystemKey.BACK) }
            Command.Home -> work("Home") { key(SystemKey.HOME) }
            Command.Recents -> work("Recent apps") { key(SystemKey.RECENTS) }
            Command.Notifications -> work("Notifications") { key(SystemKey.NOTIFICATIONS) }
            Command.QuickSettings -> work("Quick settings") { gate.refusal() ?: PhoneControl.service?.global(AccessibilityService.GLOBAL_ACTION_QUICK_SETTINGS) ?: OFF }
            is Command.Scroll -> work("Scrolling") {
                // Content terms → finger terms: to see further down, the finger swipes up.
                val swipe = when (cmd.dir) { Dir.DOWN -> "up"; Dir.UP -> "down"; Dir.LEFT -> "right"; Dir.RIGHT -> "left" }
                result(screen.run(call("swipe") { put("direction", swipe) }))
            }
            is Command.Open -> work("Opening ${cmd.app}") { result(jobs.run(call("open_app") { put("name", cmd.app) })) }
            is Command.Type -> work("Typing") {
                if (Risk.needsApproval("type", buildJsonObject { put("text", cmd.text) }, ScreenWatch.front.value.pkg)) "That looks like a password or a code; I never type those. Please type it yourself."
                else result(screen.run(call("type") { put("text", cmd.text) }))
            }
            is Command.TapNumber -> work("Tapping ${cmd.n}") {
                // Numbers only mean something while they're on screen, freshly read.
                if (!wantBadges) return@work "Say show numbers first, then the number."
                if (cmd.n in screen.passwordRefs) return@work "Number ${cmd.n} is a password field; I leave those to you."
                val label = ScreenText.labelForRef(screen.lastText, cmd.n) ?: return@work "There's no number ${cmd.n} on the screen."
                tapOrAsk(label, buildJsonObject { put("number", cmd.n) }, "tap")
            }
            is Command.Tap -> work("Looking for ${cmd.words}") {
                read()
                val line = ScreenText.find(screen.lastText, cmd.words) ?: return@work "I can't see “${cmd.words}” on the screen. Say show numbers and pick one."
                tapOrAsk(line.label, buildJsonObject { put("text", line.label) }, "tap")
            }
            is Command.LongPress -> work("Long press") {
                read()
                val line = ScreenText.find(screen.lastText, cmd.words) ?: return@work "I can't see “${cmd.words}” on the screen."
                // A held press can click, so a long press follows the tap rules.
                tapOrAsk(line.label, buildJsonObject { put("text", line.label) }, "long")
            }
            is Command.DoubleTap -> work("Double tap") {
                read()
                val line = ScreenText.find(screen.lastText, cmd.words) ?: return@work "I can't see “${cmd.words}” on the screen."
                // Tap twice at the same spot (by position, so the second tap isn't foiled by the first changing the tree).
                tapOrAsk(line.label, buildJsonObject { put("x", line.x); put("y", line.y) }, "double")
            }
            is Command.Doomscroll -> startDoom(cmd.target)
            Command.StopScroll -> if (doomscrolling) { doomscrolling = false; say("Okay, I'll stop scrolling.") { listen() } } else say("I'm not scrolling.") { listen() }
            is Command.Other -> when {
                cmd.text.isBlank() -> listen()
                !addressed -> { status("Say “Mochi, …” to ask me something"); main.postDelayed({ listen() }, 300) }
                else -> askMochi(cmd.text)
            }
        }
    }

    /** A tap/long-press/double-tap the approval rules care about waits for a spoken yes; others go straight through. */
    private fun tapOrAsk(label: String, args: JsonObject, action: String): String? {
        if (!Risk.needsApproval("tap", args, ScreenWatch.front.value.pkg, label)) return perform(label, args, action)
        val s = session
        val verb = when (action) { "long" -> "long press"; "double" -> "double tap"; else -> "tap" }
        main.post {
            if (!active || session != s) return@post
            pending = Pending(label, args, action, s, now())
            say("Shall I $verb “$label”? Say yes or no.") { listen() }
        }
        return ASKED
    }

    private fun perform(label: String, args: JsonObject, action: String): String? = when (action) {
        "long" -> screen.longPress(label)
        "double" -> {
            val first = screen.run(ToolCall("v", "tap", args))
            if (first.error) first.text else { Thread.sleep(140); result(screen.run(ToolCall("v", "tap", args))) }
        }
        else -> result(screen.run(ToolCall("v", "tap", args)))
    }

    /** After a yes: look again, and act only if the same thing is still where it was. */
    private fun confirmed(p: Pending): String? {
        read()
        val n = (p.args["number"] as? JsonPrimitive)?.content?.toIntOrNull()
        // A double tap is pinned to a position, not a label, so there's nothing to re-match.
        if (p.action != "double") {
            val still = if (n != null) ScreenText.labelForRef(screen.lastText, n) else ScreenText.find(screen.lastText, p.label)?.label
            if (still != p.label) return "The screen changed, so I didn't do it. Say it again."
        }
        return perform(p.label, p.args, p.action)
    }

    /** Hands-free feed scrolling: open the app (if named), then swipe up every few seconds until "stop". */
    private fun startDoom(target: String?) {
        doomscrolling = true
        val s = session
        status(if (target != null) "Opening $target" else "Scrolling")
        MochiService.mood(Mood.DRIVING)
        worker.execute {
            if (target != null) runCatching { jobs.run(call("open_app") { put("name", target) }) }
            main.post {
                if (!active || session != s) return@post
                say(if (target != null) "Scrolling $target for you. Say stop when you've had enough." else "Scrolling for you. Say stop when you've had enough.") { listen() }
                scheduleSwipe(s)
            }
        }
    }

    private fun scheduleSwipe(s: Int) {
        main.postDelayed({
            if (!active || session != s || !doomscrolling) return@postDelayed
            worker.execute {
                runCatching { screen.run(call("swipe") { put("direction", "up") }) }
                main.post { if (active && session == s && doomscrolling) scheduleSwipe(s) }
            }
        }, DOOM_INTERVAL)
    }

    /** Runs [block] off the main thread; an error message is spoken, then listening resumes. */
    private fun work(label: String, block: () -> String?) {
        val s = session
        status(label)
        MochiService.mood(Mood.DRIVING)
        worker.execute {
            val out = try { block() } catch (e: InterruptedException) { return@execute } catch (e: Exception) { "That didn't work: ${e.message ?: e.javaClass.simpleName}" }
            main.post {
                if (!active || session != s || out == ASKED) return@post
                if (wantBadges) refreshBadges()
                if (out != null) say(out) { listen() } else main.postDelayed({ listen() }, 200)
            }
        }
    }

    /** Numbers come back for the new screen once it has settled (an app opening, a list scrolling). */
    private fun refreshBadges() {
        hideBadges()
        val s = session
        main.postDelayed({
            if (!active || session != s || !wantBadges) return@postDelayed
            worker.execute { runCatching { read() }; main.post { if (session == s) showBadges() } }
        }, SETTLE_MS)
    }

    private fun askMochi(text: String) {
        val s = session
        status("Thinking…")
        MochiService.mood(Mood.THINKING)
        Conversation.init(context)
        val before = Conversation.state.value.items.size
        Conversation.send(text)
        worker.execute {
            try {
                val until = now() + 60_000
                Thread.sleep(400)
                while (active && session == s && Conversation.state.value.running && now() < until) Thread.sleep(300)
            } catch (e: InterruptedException) { return@execute }
            val answer = Conversation.state.value.items.drop(before).filterIsInstance<Item.Mochi>().lastOrNull()?.text
            main.post { if (active && session == s) { if (answer != null) say(answer) { listen() } else listen() } }
        }
    }

    private fun read() { screen.run(call("read_screen") {}) }

    /** The visible text, to be spoken by [work] (which listens again only after it has been read out). */
    private fun readAloudText(): String {
        gate.refusal()?.let { return it }
        val svc = PhoneControl.service ?: return OFF
        val pkg = svc.foreground() ?: return "There's nothing to read here."
        return svc.texts(setOf(pkg)).distinct().joinToString(". ").take(700).ifBlank { "There's nothing to read here." }
    }

    private fun key(k: SystemKey): String? = gate.refusal() ?: PhoneControl.service?.key(k) ?: OFF

    private fun result(r: dev.blaise.mochi.brain.ToolResult): String? = if (r.error) r.text else null

    private fun call(name: String, args: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit) = ToolCall("v", name, buildJsonObject(args))

    /**
     * Speaks, then runs [then] once (only in this session). The mic is off the whole time so Mochi
     * never hears itself; a watchdog moves on if the speech engine never reports the end.
     */
    private fun say(text: String, then: () -> Unit) {
        voiceIn?.stop(); voiceIn = null
        val s = session
        var fired = false
        val go = Runnable { if (!fired) { fired = true; if (active && session == s) then() } }
        val vo = out()
        vo.onDone = { main.post(go) }
        if (!vo.speak(text, force = true)) { main.post(go); return }
        main.postDelayed(go, (4_000L + text.length * 90L).coerceAtMost(40_000L))
    }

    // ── The status pill ──────────────────────────────────────────────────────────

    private fun status(text: String) = main.post { pillText?.text = text }

    private fun showPill() {
        if (pill != null) return
        val dp = context.resources.displayMetrics.density
        val pose = MoodAnimator().also { it.set(Mood.LISTENING, 0.0) }.pose(1.0)
        val row = LinearLayout(context).apply {
            orientation = LinearLayout.HORIZONTAL; gravity = Gravity.CENTER_VERTICAL
            setPadding((10 * dp).toInt(), (8 * dp).toInt(), (6 * dp).toInt(), (8 * dp).toInt())
            background = GradientDrawable().apply { cornerRadius = 28 * dp; setColor(0xF02E2E5C.toInt()); setStroke((1 * dp).toInt(), 0x66FFB547) }
            elevation = 8 * dp
            addView(ImageView(context).apply { setImageBitmap(MochiBitmaps.render(MochiFrame(SkyState.look(context), pose, sky = false), (34 * dp).toInt())) })
            pillText = TextView(context).apply {
                setTextColor(0xFFFBF3EA.toInt()); setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                maxLines = 1; ellipsize = TextUtils.TruncateAt.END
                maxWidth = (context.resources.displayMetrics.widthPixels * 0.55f).toInt()
                setPadding((8 * dp).toInt(), 0, (8 * dp).toInt(), 0)
            }
            addView(pillText)
            addView(TextView(context).apply {
                text = "■"; setTextColor(0xFFFFB547.toInt()); setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
                setPadding((12 * dp).toInt(), (6 * dp).toInt(), (12 * dp).toInt(), (6 * dp).toInt())
                contentDescription = "Stop voice control"
                setOnClickListener { stop("Voice control is off.") }
            })
        }
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.BOTTOM or Gravity.CENTER_HORIZONTAL; y = (72 * dp).toInt() }
        if (runCatching { wm.addView(row, lp) }.isSuccess) pill = row
    }

    private fun hidePill() { pill?.let { runCatching { wm.removeViewImmediate(it) } }; pill = null; pillText = null }

    // ── Number badges (Voice Access's "show numbers") ────────────────────────────

    private fun showBadges() {
        if (!active || !wantBadges) return
        // The tree's fractions are of the whole display (navigation bar included), as the service measures it.
        val full = wm.maximumWindowMetrics.bounds
        val spots = ScreenText.lines(screen.lastText)
            .filter { it.ref != null && it.ref !in screen.passwordRefs }   // never over password fields
            .map { Badges.Spot(it.ref!!, (it.x * full.width()).toFloat(), (it.y * full.height()).toFloat()) }
        val b = badges
        if (b != null) { b.spots = spots; b.invalidate(); return }
        val v = Badges(context).also { it.spots = spots }
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            // Android 12+ blocks touches through an opaque window of another app; at 0.8 they pass.
            alpha = 0.8f
        }
        if (runCatching { wm.addView(v, lp) }.isSuccess) badges = v
    }

    private fun hideBadges() { main.post { badges?.let { runCatching { wm.removeViewImmediate(it) } }; badges = null } }

    /** Numbered amber dots over every tappable item; touches pass straight through. */
    private class Badges(context: Context) : View(context) {
        data class Spot(val n: Int, val x: Float, val y: Float)
        var spots: List<Spot> = emptyList()
        private val dp = context.resources.displayMetrics.density
        private val dot = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xF2FFB547.toInt() }
        private val ring = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF1D1934.toInt(); style = Paint.Style.STROKE; strokeWidth = 1.5f * dp }
        private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = 0xFF1D1934.toInt(); textAlign = Paint.Align.CENTER; textSize = 11 * dp; isFakeBoldText = true }
        override fun onDraw(canvas: Canvas) {
            val r = 11 * dp
            val loc = IntArray(2).also { getLocationOnScreen(it) }
            for (s in spots) {
                val x = s.x - loc[0]; val y = s.y - loc[1]
                canvas.drawCircle(x, y, r, dot); canvas.drawCircle(x, y, r, ring)
                canvas.drawText(s.n.toString(), x, y + text.textSize * 0.36f, text)
            }
        }
    }

    companion object {
        /** Whether voice control is running (the Mochi tab's button reads it). */
        val activeFlow = kotlinx.coroutines.flow.MutableStateFlow(false)
        private const val MAX_SESSION_MS = 15 * 60_000L
        private const val PENDING_MS = 10_000L
        private const val SETTLE_MS = 700L
        private const val IDLE_MS = 60_000L
        private const val DOOM_INTERVAL = 5_000L
        private const val OFF = "The accessibility service is off."
        private const val ASKED = "\u0000asked"
    }
}
