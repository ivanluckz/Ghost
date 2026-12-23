package com.ghostprime.connector

import android.annotation.SuppressLint
import android.app.KeyguardManager
import android.content.Context
import android.media.AudioManager
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/** What the user drew on their screen with the pen, for the next message. */
class Sketch(val image: String?, val about: String)

// The Assistant itself: one conversation, one running task, one queue, whoever is looking. The app's
// Assistant tab and the floating ghost's card are both just faces of it, so a task started from
// either goes on when the app is closed. Main thread only, except where the agent's thread is named.
@SuppressLint("StaticFieldLeak") // holds the application context
object Engine {
    interface Face {
        fun user(text: String) {}
        fun answer(text: String, stopped: Boolean, failed: Boolean) {}
        fun note(text: String) {}
        /** [done] arrives later, on the main thread, through [stepDone] with the same id. */
        fun step(id: Int, label: String) {}
        fun stepDone(id: Int, ok: Boolean, err: String?) {}
        fun waiting(q: Question) {}
        fun resolved(q: Question, answer: Any?) {}
        /** Words that couldn't run yet (no key, Accessibility off): put them back in the box. */
        fun giveBack(text: String) {}
        fun changed() {}
        fun cleared() {}
    }

    /** An approval (answer: Boolean) or a question (answer: String) the agent is waiting on. */
    class Question(val approval: Boolean, val text: String, val details: String) {
        internal val latch = CountDownLatch(1)
        @Volatile internal var answer: Any? = null
    }

    private sealed class Said { class User(val t: String) : Said(); class Ghost(val t: String) : Said(); class Note(val t: String) : Said() }

    private lateinit var ctx: Context
    private val ui = Handler(Looper.getMainLooper())
    private val faces = java.util.concurrent.CopyOnWriteArrayList<Face>()
    private val log = ArrayDeque<Said>()
    private var provider: Provider? = null // kept across messages: one conversation until "New"
    private var providerFor = ""
    private var mute = false // the last message got no answer from the AI at all
    @Volatile private var agent: Job? = null
    private var task = "" // its words
    private var saved = emptyList<String>() // in Prefs.tasks: this one and the queue
    private var withLaptop = false // the last task went to the laptop, so "close it" means something there
    private var voice: Mouth? = null
    private val mouth get() = voice ?: Mouth(ctx).also { voice = it }

    const val UNLOCK = "Unlock your phone first."
    val queue = ArrayDeque<String>() // said or typed while a task was running; run in order
    var steps = 0; private set
    var question: Question? = null; private set
    /** The task waits for the internet. */
    var offline = false; private set
    private var since = 0L // it began to wait
    private var late = false // it waited so long that nobody may be listening any more
    var sketch: Sketch? = null
    /** Said when nothing could show it; the next face takes it. */
    private var unsaid: String? = null
    val running get() = agent != null
    val onLaptop get() = agent is LaptopTask
    var makeProvider: (String, String, String, String) -> Provider = AiClient::create

    fun init(c: Context) {
        if (::ctx.isInitialized) return
        ctx = c.applicationContext
        // The phone may have closed the app in the middle of a task. It leaves the notifications standing then, though nobody works or waits any more.
        Notifications.clearRunning(ctx)
        Notifications.clearAttention(ctx)
        saved = Prefs.tasks(ctx)
        if (saved.isEmpty()) return
        say(Said.User(saved[0]))
        say(Said.Note("Ghost-Prime was closed in the middle of this, so it may not be finished. Ask again if you still want it." +
            if (saved.size > 1) " Not begun: ${saved.drop(1).joinToString(" · ")}" else ""))
    }

    fun attach(f: Face) {
        faces += f
        for (s in log) when (s) { is Said.User -> f.user(s.t); is Said.Ghost -> f.answer(s.t, false, false); is Said.Note -> f.note(s.t) }
        question?.let { f.waiting(it) }
        unsaid?.let { unsaid = null; f.giveBack(it) }
        f.changed()
    }

    fun detach(f: Face) { faces -= f }

    private fun say(s: Said) { log.addLast(s); while (log.size > 40) log.removeFirst() }
    fun note(text: String) { say(Said.Note(text)); faces.forEach { it.note(text) } }
    private fun changed() {
        val now = if (running) listOf(task) + queue else emptyList()
        if (now != saved) { saved = now; Prefs.saveTasks(ctx, now) }
        faces.forEach { it.changed() }
    }

    var instant: Boolean
        get() = Prefs.instant(ctx)
        set(on) {
            if (on == instant) return
            Prefs.saveInstant(ctx, on)
            if (on) mouth.hush()
            note((if (on) "Just do it: no talking, not even when it's done. I still ask before anything that buys, sends or deletes."
            else "Talk: I read my replies and questions aloud, unless the phone is locked or silent.") + if (running) " The task running now finishes as it started." else "")
            changed()
        }

    fun missing(): String? = when {
        Prefs.aiKey(ctx, Prefs.provider(ctx)).isEmpty() -> "Add your ${AiClient.PROVIDERS[Prefs.provider(ctx)]} API key first (Assistant tab, settings at the top right)."
        !GhostAccessibilityService.isReady() -> "Turn on the Accessibility switch first (Connection tab → 1), so Ghost-Prime can use the phone."
        else -> null
    }

    // ---------- In ----------

    /** Somebody tries to answer a card by voice, in one of Spoken.TAGS. */
    private val YES_NO = Regex("(yes|yeah|yep|ok|okay|sure|approve|allow|go ahead|do it|no|nope|deny|oui|d['’]accord|vas-y|non|yego|yee|oya|emeza|ndiyo|ndio|sawa|hapana|ja|klar|nein)([ ,]+\\S+){0,2}[.!]?", RegexOption.IGNORE_CASE)

    /** Spoken words. False when they can't run yet. */
    fun heard(text: String, unlocked: Boolean = false): Boolean {
        if (STOP.matches(text)) { stopAll(); return true }
        // Consent stays a tap: a misheard word must not approve a purchase.
        if (question?.approval == true && YES_NO.matches(text)) { note("Tap Approve or Deny. I don't take that by voice."); return true }
        return submit(text, unlocked)
    }

    /** Answers the open question, queues behind the running task, or starts. False if it can't run yet. On a locked phone nobody gives it
     *  anything to do. [unlocked]: the PIN was given this moment, and the lock may not know it yet. */
    fun submit(text: String, unlocked: Boolean = false): Boolean {
        mouth.hush()
        if (!unlocked && Lock.on(ctx)) {
            note(UNLOCK)
            if (faces.isEmpty()) unsaid = text else faces.forEach { it.giveBack(text) }
            return false
        }
        question?.let { if (!it.approval) { resolve(it, text, unlocked); return true } }
        if (running) {
            // While the task waits, for the internet or for a tap on its card, a switch needn't wait with it: it uses neither.
            if (offline || question != null) PhoneAgent.switch(text)?.let { action ->
                note("${text.trim().replaceFirstChar { it.uppercase() }}: ${try { DeviceTools.run(ctx, action) } catch (e: Exception) { e.message ?: "that didn't work." }}")
                return true
            }
            queue.addLast(text)
            if (question != null) note("That comes next. Tap Approve or Deny first.")
            Notifications.running(ctx, queue.size)
            changed()
            return true
        }
        return start(text)
    }

    /** Whoever holds a locked phone can only say no. */
    fun resolve(q: Question, answer: Any, unlocked: Boolean = false) {
        if (question !== q) return
        if (answer != false && !unlocked && Lock.on(ctx)) return note(UNLOCK)
        question = null
        q.answer = answer
        q.latch.countDown()
        late = false
        mouth.hush()
        Overlay.clear("wait")
        faces.forEach { it.resolved(q, answer) }
        changed()
    }

    fun clearQueue() { queue.clear(); if (running) Notifications.running(ctx, 0); changed() }

    fun stopAll() {
        queue.clear()
        Ears.resume = null
        mouth.hush()
        agent?.stopped = true
        changed()
    }

    fun newChat() {
        stopAll()
        provider = null
        sketch = null
        withLaptop = false
        log.clear()
        faces.forEach { it.cleared() }
        changed()
    }

    fun hush() = mouth.hush()

    // ---------- Run ----------

    private fun start(text: String): Boolean {
        val forLaptop = if (sketch == null) Laptop.direct(text, withLaptop) else null
        // The laptop has its own AI: neither the key nor the Accessibility switch is needed for it.
        val why = if (forLaptop == null) missing()
        else if (!Laptop.paired(ctx)) "Pair with your laptop first (Connection tab), then I can do that there." else null
        if (why != null) {
            note(why)
            if (faces.isEmpty()) unsaid = text else faces.forEach { it.giveBack(text) }
            return false
        }
        withLaptop = forLaptop != null
        if (forLaptop != null) {
            val job = LaptopTask(ctx, agentUi, instant)
            launch(job, text) { job.run(forLaptop) }
            return true
        }
        val p = Prefs.provider(ctx)
        val key = Prefs.aiKey(ctx, p)
        val base = Prefs.aiBase(ctx, p)
        // The key is part of the identity too, so a corrected key takes effect without a new chat.
        val wanted = "$p:${Prefs.aiModel(ctx, p)}:$base:${key.hashCode()}"
        if (provider == null || providerFor != wanted) {
            provider = makeProvider(p, key, Prefs.aiModel(ctx, p), base)
            providerFor = wanted
            mute = false
        }
        val drawn = sketch
        sketch = null
        val a = PhoneAgent(ctx, provider!!, agentUi, instant)
        launch(a, text) { a.run(text, drawn) }
        return true
    }

    private fun launch(a: Job, text: String, run: () -> String) {
        say(Said.User(text))
        faces.forEach { it.user(text) }
        agent = a
        task = text
        steps = 0
        late = false
        Notifications.running(ctx, queue.size)
        Overlay.show("run", Overlay.Mood.WORKING, if (onLaptop) "Over to your laptop" else "On it")
        // The frame means "I'm using this screen". The laptop isn't: a glimpse, then the phone is yours.
        if (onLaptop) ui.postDelayed({ if (agent === a) Overlay.clear("run") }, 2500)
        changed()
        Thread {
            var e: Exception? = null
            val answer = try { run() } catch (x: Exception) {
                e = x
                x.message ?: x.toString()
            }
            ui.post { ended(a, answer, e) }
        }.start()
    }

    private fun ended(a: Job, answer: String, e: Exception?) {
        val failed = e != null
        val over = a is PhoneAgent && conversationOver(a, e)
        agent = null
        offline = false
        question?.let { q -> question = null; faces.forEach { it.resolved(q, null) } }
        Overlay.clear("run")
        Overlay.clear("wait")
        Notifications.clearRunning(ctx)
        say(Said.Ghost(answer))
        faces.forEach { it.answer(answer, a.stopped, failed) }
        if (over) note("The next message starts a new conversation: the AI won't know what is above.")
        if (failed && queue.isNotEmpty()) {
            // The same problem (no key, no quota, no internet) would hit every one of them.
            note("Not run because of that problem: ${queue.joinToString(" · ")}")
            queue.clear()
        }
        val next = queue.removeFirstOrNull()
        if (next != null) { if (!start(next)) queue.clear() } else if (!a.stopped) speak(answer)
        changed()
    }

    /** After a failure the conversation stays, or "try again" would mean nothing to the AI. A new one begins when it is the conversation that
     *  went wrong: the AI refuses it, or two messages in a row got no answer at all. By then it can be too long for a limit per minute. */
    private fun conversationOver(a: PhoneAgent, e: Exception?): Boolean {
        val quiet = e != null && e !is AiClient.NoLine && !a.answered
        val over = e != null && AiClient.spoils(e) || quiet && mute
        mute = quiet
        if (over) provider = null
        return over
    }

    /** Talk mode only. Never over the user, and with the mic off so it doesn't hear itself. Nor where it would surprise: speech goes out
     *  like music, which a phone set to silent still plays. */
    private fun speak(text: String) {
        val ears = Ears.active
        if (instant || ears?.hearing == true) return
        if (late || ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked) return
        if (ctx.getSystemService(AudioManager::class.java).ringerMode != AudioManager.RINGER_MODE_NORMAL) return
        if (ears != null) { ears.cancel(); Ears.resume = ears }
        mouth.say(text) { Ears.resume?.let { Ears.resume = null; it.start() } }
    }

    private val agentUi = object : PhoneAgent.Ui {
        private var ids = 0

        override fun step(label: String): (Boolean, String?) -> Unit {
            val id = ++ids
            ui.post {
                steps++
                if (!onLaptop) Overlay.show("run", Overlay.Mood.WORKING, label)
                faces.forEach { it.step(id, label) }
                changed()
            }
            return { ok, err -> ui.post { faces.forEach { it.stepDone(id, ok, err) } } }
        }

        override fun beforeStart() {
            // The first step often leaves the app the user speaks into: let a sentence that has
            // already begun finish, so it lands in the queue. Capped in case speech never ends.
            val until = System.currentTimeMillis() + 10_000
            while (Ears.active?.hearing == true && agent?.stopped != true && System.currentTimeMillis() < until) Thread.sleep(50)
        }

        override fun offline(on: Boolean) {
            ui.post {
                offline = on
                val now = SystemClock.elapsedRealtime()
                if (on) since = now else if (now - since > 60_000) late = true
                // The screen is the user's meanwhile: no frame around it, and it may lock itself.
                if (on) Overlay.clear("run") else Overlay.show("run", Overlay.Mood.WORKING, "Back online")
                Notifications.running(ctx, queue.size)
                changed()
            }
        }

        override fun stop() { ui.post { stopAll() } } // before ended(), so that the queue goes too

        override fun approve(action: String, details: String) = wait(Question(true, action, details)) as? Boolean ?: false
        override fun approveWhile(action: String, details: String, open: () -> Boolean) = wait(Question(true, action, details), open) as? Boolean ?: false
        override fun ask(question: String) = wait(Question(false, question, "")) as? String ?: "The user stopped the task."
    }

    // Agent's thread: shows the question everywhere and blocks until it is answered or stopped.
    private fun wait(q: Question, open: () -> Boolean = { true }): Any? {
        ui.post {
            question = q
            Overlay.show("wait", Overlay.Mood.WAITING, "Ghost-Prime needs you")
            faces.forEach { it.waiting(q) }
            changed()
            speak(if (q.approval) "I need your approval. ${q.text}" else q.text)
        }
        // The floating card asks on the spot; a notification only when that can't be seen.
        if (!GhostPet.visible && !MainActivity.front || ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked) Notifications.attention(ctx, q.text)
        var n = 0
        while (!q.latch.await(300, TimeUnit.MILLISECONDS)) {
            if (agent?.stopped == true) break
            if (++n % 4 == 0 && !open()) { // answered elsewhere
                ui.post { if (question === q) { question = null; mouth.hush(); Overlay.clear("wait"); faces.forEach { it.resolved(q, null) }; changed() } }
                break
            }
        }
        Notifications.clearAttention(ctx)
        return q.answer
    }
}
