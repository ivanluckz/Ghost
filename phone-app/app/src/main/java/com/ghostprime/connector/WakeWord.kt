package com.ghostprime.connector

import android.app.Activity
import android.app.KeyguardManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import android.os.VibrationEffect
import android.os.Vibrator
import com.k2fsa.sherpa.onnx.FeatureConfig
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig

/** Hears the wake phrase in 16 kHz mono sound. Behind an interface so tests need no native library. */
interface Spotter {
    fun hears(samples: FloatArray): Boolean
    fun close()
}

/** "Hey Ghost" on the phone itself (sherpa-onnx, assets/wake): nothing is recorded or sent anywhere. */
class GhostSpotter(ctx: Context) : Spotter {
    private val spotter = KeywordSpotter(ctx.assets, KeywordSpotterConfig(
        featConfig = FeatureConfig(sampleRate = 16000, featureDim = 80),
        modelConfig = OnlineModelConfig(
            transducer = OnlineTransducerModelConfig(encoder = "wake/encoder.onnx", decoder = "wake/decoder.onnx", joiner = "wake/joiner.onnx"),
            tokens = "wake/tokens.txt", numThreads = 1, provider = "cpu"),
        keywordsFile = "wake/keywords.txt",
        // Tuned on 188 synthetic clips in many voices: 92% caught, and of 18 other sentences only
        // "Hey, go straight home" set it off. Lower the score or raise the threshold if it wakes too easily.
        keywordsScore = 3f, keywordsThreshold = 0.05f))
    private val stream = spotter.createStream()

    override fun hears(samples: FloatArray): Boolean {
        stream.acceptWaveform(samples, 16000)
        var hit = false
        while (spotter.isReady(stream)) {
            spotter.decode(stream)
            if (spotter.getResult(stream).keyword.isNotEmpty()) { hit = true; spotter.reset(stream) }
        }
        return hit
    }

    override fun close() { stream.release(); spotter.release() }
}

// "Hey Ghost", also with the screen off or locked. A microphone foreground service: Android only
// lets one start while the app is on screen, so after a reboot a notification asks for one tap.
//
// Unlocked, what you say goes to the Assistant tab like a typed message. Locked, anyone could be
// speaking, so it gets a separate conversation that can only talk and use harmless switches
// (DeviceTools); anything else asks for your fingerprint or PIN first (WakeActivity).
class WakeService : Service() {
    companion object {
        @Volatile var instance: WakeService? = null; private set

        var makeSpotter: (Context) -> Spotter = { GhostSpotter(it) }

        // Whoever else needs the mic, or is making sound, holds the wake word off meanwhile.
        private val holds = java.util.Collections.synchronizedSet(HashSet<Any>())
        fun hold(who: Any) { holds.add(who) }
        fun release(who: Any) { holds.remove(who) }
        fun held() = holds.isNotEmpty()

        fun allowed(c: Context) = c.checkSelfPermission(android.Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED

        /** Call with the app on screen. Does nothing unless "Hey Ghost" is switched on. */
        fun startIfWanted(a: Activity) {
            if (Trial.fatal(a, Trial.WAKE)) { Prefs.saveWake(a, false); Engine.note("\"Hey Ghost\" made this app close by itself twice, so I turned it off. You can try it again in Settings.") }
            if (instance != null || !Prefs.wake(a)) return
            if (allowed(a)) runCatching { a.startForegroundService(Intent(a, WakeService::class.java).putExtra("fromApp", true)) }
            else a.requestPermissions(arrayOf(android.Manifest.permission.RECORD_AUDIO), AssistantPanel.REQ_WAKE) // it was "only this time". A no switches it off
        }

        fun stop(c: Context) { c.stopService(Intent(c, WakeService::class.java)) }
    }

    /** What the lock screen shows. */
    data class Scene(val title: String, val text: String = "", val unlock: Boolean = false, val over: Boolean = false)
    var scene = Scene("Listening…"); private set
    var onScene: ((Scene) -> Unit)? = null

    private val ui = Handler(Looper.getMainLooper())
    @Volatile private var alive = false
    private var wakeLock: PowerManager.WakeLock? = null
    private val mouth by lazy { Mouth(this) }
    private var busy = false // from "Hey Ghost" until the sentence is dealt with
    private var got = false
    private var asked = "" // waiting for the unlock
    private var askedAt = 0L
    private var lockedRun: PhoneAgent? = null
    private val earsLazy = lazy { Ears(this, { heard(it) }, { on, partial -> listening(on, partial) }, { problem(it) }) }
    private val ears by earsLazy

    override fun onBind(i: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        // A restart by the system (no intent) happens in the background, where the mic would stay silent.
        val ok = intent?.getBooleanExtra("fromApp", false) == true && allowed(this) &&
            runCatching { Notifications.startForeground(this, NotificationKind.WAKE) }.isSuccess
        if (!ok) {
            Notifications.wakeAsleep(this)
            stopSelf()
            return START_NOT_STICKY
        }
        Notifications.clearWakeAsleep(this)
        if (!alive) {
            Engine.init(this)
            instance = this
            alive = true
            wakeLock = getSystemService(PowerManager::class.java).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "ghostprime:wake").also { it.acquire() }
            Thread({ listen() }, "hey-ghost").start()
        }
        return START_STICKY
    }

    override fun onDestroy() {
        alive = false
        if (instance === this) instance = null
        ui.removeCallbacksAndMessages(null)
        Lock.forget(opened)
        lockedRun?.stopped = true
        if (earsLazy.isInitialized()) ears.destroy()
        mouth.shutdown()
        release(this)
        Overlay.clear("wake")
        wakeLock?.let { if (it.isHeld) it.release() }
        super.onDestroy()
    }

    private fun listen() {
        Trial.begin(this, Trial.WAKE, last = true) // a library that crashes isn't caught below
        val spotter = try { makeSpotter(this) } catch (e: Throwable) { // also a missing native library
            ui.post { Notifications.wakeAsleep(this, "\"Hey Ghost\" doesn't work on this phone's processor"); stopSelf() }
            return
        }
        var rec: AudioRecord? = null
        val buf = ShortArray(1600) // 0.1 s
        val f = FloatArray(buf.size)
        while (alive) {
            if (held()) {
                rec?.release(); rec = null
                Thread.sleep(80)
                continue
            }
            val r = rec ?: open().also { rec = it }
            val n = r?.read(buf, 0, buf.size) ?: -1
            if (n <= 0) { // another app or a call has the mic: try again shortly
                rec?.release(); rec = null
                Thread.sleep(700)
                continue
            }
            for (i in 0 until n) f[i] = buf[i] / 32768f
            if (spotter.hears(if (n == f.size) f else f.copyOf(n)) && !held()) {
                hold(this) // here, not on the main thread: the mic must be free before the recogniser starts
                rec?.release(); rec = null
                ui.post { wake() }
            }
        }
        rec?.release()
        spotter.close()
    }

    @android.annotation.SuppressLint("MissingPermission") // checked in onStartCommand
    private fun open(): AudioRecord? = runCatching {
        val min = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
        AudioRecord(MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, 16000))
            .also { if (it.state != AudioRecord.STATE_INITIALIZED) { it.release(); error("no mic") }; it.startRecording() }
    }.getOrNull()

    private fun locked() = getSystemService(KeyguardManager::class.java).isKeyguardLocked

    // ---------- One "Hey Ghost" (main thread) ----------

    fun wake() {
        if (busy || !alive) return
        hold(this)
        busy = true
        got = false
        lockedRun?.stopped = true
        drop()
        getSystemService(Vibrator::class.java)?.vibrate(VibrationEffect.createOneShot(45, VibrationEffect.DEFAULT_AMPLITUDE))
        set(Scene("Listening…"))
        // Allowed from the background because this app has an accessibility service running.
        if (locked() || !getSystemService(PowerManager::class.java).isInteractive) runCatching { startActivity(Intent(this, WakeActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
        ears.start()
        if (!ears.on) done()
    }

    private fun listening(on: Boolean, partial: String) {
        if (on) { if (partial.isNotEmpty()) set(Scene("Listening…", partial)) }
        else if (busy && !got) ui.post { if (busy && !got) { set(Scene("Didn't hear anything", over = true)); done() } }
    }

    private fun problem(why: String) {
        got = true
        set(Scene("Can't listen", why, over = true))
        done()
    }

    private fun heard(text: String) {
        if (!busy || got) return
        got = true
        ears.cancel()
        done()
        if (locked()) runLocked(text) else { set(Scene("On it", text, over = true)); deliver(text) }
    }

    private fun done() {
        busy = false
        release(this)
    }

    private fun set(s: Scene) { scene = s; onScene?.invoke(s) }

    private fun deliver(text: String, unlocked: Boolean = false) {
        if (Engine.heard(text, unlocked)) return
        // It needs something from you first (a key, the Accessibility switch): that takes the real app.
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP))
        // Without that switch Android lets nothing come to the front from here, and doesn't say so. Should the app come up after all, it takes this away.
        if (!GhostAccessibilityService.isReady() && !MainActivity.front) Engine.missing()?.let { Notifications.attention(this, it) }
    }

    // ---------- Locked ----------

    private fun runLocked(text: String) {
        if (STOP.matches(text)) { Engine.stopAll(); set(Scene("Stopped", over = true)); return }
        if (Laptop.mentioned(text)) return needUnlock(text) // a stranger's voice must not reach your laptop
        val p = Prefs.provider(this)
        val key = Prefs.aiKey(this, p)
        if (key.isEmpty()) return set(Scene("No AI key yet", "Unlock and add one in Ghost-Prime's settings.", over = true))
        set(Scene("Thinking…", text))
        Overlay.show("wake", Overlay.Mood.WORKING, "Thinking…")
        // Its own conversation: the one on the Assistant tab may hold things a stranger shouldn't hear.
        val agent = PhoneAgent(this, makeProvider(p, key), lockedUi, Prefs.instant(this), locked = true)
        lockedRun = agent
        Thread {
            val answer = try { agent.run(text) } catch (e: Exception) { e.message ?: e.toString() }
            ui.post {
                if (lockedRun !== agent) return@post // a newer "Hey Ghost" took over
                lockedRun = null
                Overlay.clear("wake")
                if (agent.needsUnlock) needUnlock(text)
                else if (!agent.stopped) {
                    set(Scene(text, answer, over = true))
                    if (!Prefs.instant(this)) mouth.say(answer) {}
                }
            }
        }.start()
    }

    private fun needUnlock(text: String) {
        asked = text
        askedAt = SystemClock.elapsedRealtime()
        Lock.watch(this, opened)
        if (!locked()) return unlocked()
        set(Scene("Unlock to continue", text, unlock = true))
        if (!Prefs.instant(this)) mouth.say("Unlock your phone and I'll do it.") {}
    }

    var makeProvider: (String, String) -> Provider = { p, key -> AiClient.create(p, key, Prefs.aiModel(this, p), Prefs.aiBase(this, p)) }

    /** The fingerprint or PIN was given: what was asked now goes to the full Assistant. */
    fun unlocked() {
        val text = asked
        drop()
        if (text.isEmpty()) return
        set(Scene("On it", text, over = true))
        deliver(text, unlocked = true)
    }

    /** Unlocked in any other way than [WakeActivity] asks for, which Android doesn't tell it. Ghost said it would do it then, and that holds
     *  for a minute. Later it may have been anybody who asked, so then it takes the "Unlock" beside the words. */
    private val opened: () -> Unit = { if (!locked() && SystemClock.elapsedRealtime() - askedAt < 60_000) unlocked() }

    /** What waits for the unlock isn't wanted any more. */
    fun drop() {
        asked = ""
        Lock.forget(opened)
        mouth.hush()
    }

    private val lockedUi = object : PhoneAgent.Ui {
        override fun step(label: String): (Boolean, String?) -> Unit = { _, _ -> }
        override fun approve(action: String, details: String) = false
        override fun ask(question: String) = ""
    }
}

/** "Stop", "cancel that": said, these end the work instead of becoming a task. Also in Kinyarwanda, French, Swahili and German (Spoken). */
val STOP = Regex("((stop|cancel)( (it|that|everything))?|hagarara|hagarika|arrête|annule|simama|acha|stopp|halt)[.!]?", RegexOption.IGNORE_CASE)

/** After a restart or an update the mic can't start by itself: ask for the one tap it needs. The link to the laptop can. */
class BootReceiver : android.content.BroadcastReceiver() {
    override fun onReceive(c: Context, i: Intent) {
        if (i.action != Intent.ACTION_BOOT_COMPLETED && i.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        if (Prefs.wake(c)) Notifications.wakeAsleep(c)
        BridgeService.startIfWanted(c)
    }
}
