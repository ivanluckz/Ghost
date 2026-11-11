package dev.blaise.leonis.ghost.care

import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.os.Handler
import android.os.Looper
import android.os.PowerManager
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import dev.blaise.leonis.control.PhoneControl
import dev.blaise.leonis.remote.SystemKey
import dev.blaise.leonis.ghost.GhostBitmaps
import dev.blaise.leonis.ghost.GhostFrame
import dev.blaise.leonis.ghost.SkyState
import dev.blaise.leonis.ghost.brain.GhostGate
import dev.blaise.ghost.Mood
import dev.blaise.ghost.MoodAnimator
import dev.blaise.ghost.care.RelayReader
import dev.blaise.ghost.care.RelayState
import dev.blaise.ghost.care.RelayTargets
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

/**
 * The masked relay (design §3b): when Ghost has no key or no quota left, it asks the Gemini that the
 * Google app already serves on the phone, behind a full-screen Ghost cover, reads the answer off the
 * screen and shows it as Ghost's. Read-only: no tools, nothing but typing the question and pressing
 * Send. It needs Ghost's screen switch and the accessibility service, never runs on the lock screen,
 * and always takes the cover down: on an answer, on the 25-second limit, on Stop, on Back or Home,
 * and on any error. When it gives up, Gemini's own screen stays so the person sees the answer there.
 */
object GeminiRelay {
    sealed interface Result {
        data class Reply(val text: String) : Result
        /** [shown]: Gemini is left on screen with the question (the person can read it there). */
        data class Failed(val why: String, val shown: Boolean) : Result
    }

    private val PKGS = setOf(RelayTargets.GOOGLE_APP, RelayTargets.GEMINI_APP)
    private const val POLL_MS = 500L
    private const val OPEN_MS = 7_000L
    /** One deadline for the whole relay, opening and typing included (design §3b). */
    private const val LIMIT_MS = 25_000L
    /** A streaming answer can pause; slower than Ghost's own 1.5 s so a half answer is not taken. */
    private const val STABLE_MS = 3_000L

    private val main = Handler(Looper.getMainLooper())
    @Volatile private var stopped = false
    /** True while the cover is up: nudges keep quiet so nothing lands on top of it. */
    @Volatile var running = false
        private set

    /** Whether the relay could run now (otherwise the plain hand-off is used). */
    fun available(context: Context): Boolean = GhostGate(context).open && entry(context) != null

    fun stop() { stopped = true }

    /** Blocking; call off the main thread. */
    fun ask(context: Context, prompt: String): Result {
        val ctx = context.applicationContext
        if (!GhostGate(ctx).open) return Result.Failed("screen switch off", false)
        if (!ctx.getSystemService(PowerManager::class.java).isInteractive || ctx.getSystemService(KeyguardManager::class.java).isKeyguardLocked)
            return Result.Failed("locked", false)
        val open = entry(ctx) ?: return Result.Failed("no Gemini on this phone", false)
        stopped = false
        running = true
        val cover = Cover(ctx)
        try {
            if (!cover.show()) return Result.Failed("no overlay permission", false)
            ctx.startActivity(open)
            val start = System.currentTimeMillis()
            var seenGemini = false
            var sent = false
            val reader = RelayReader(prompt.trim(), stableMs = STABLE_MS, limitMs = LIMIT_MS)
            while (true) {
                Thread.sleep(POLL_MS)
                if (stopped) return Result.Failed("stopped", seenGemini)
                val svc = PhoneControl.service ?: return Result.Failed("accessibility off", seenGemini)
                val now = System.currentTimeMillis()
                val up = svc.showing(PKGS)
                if (up) seenGemini = true
                else if (seenGemini) return Result.Failed("closed", false)   // Back or Home: the person took over
                else if (now - start > OPEN_MS) return Result.Failed("Gemini did not open", false)
                if (now - start > LIMIT_MS) return Result.Failed(if (sent) "no answer in time" else "could not type the question", sent)
                if (!up) continue
                if (!sent) {
                    reader.baseline(svc.texts(PKGS))   // whatever is already there (an old chat) is never the answer
                    if (svc.fillAndSend(PKGS, prompt) == null) sent = true
                    continue
                }
                when (val r = reader.feedTexts(now, svc.texts(PKGS))) {
                    is RelayState.Done -> { svc.key(SystemKey.BACK); return Result.Reply(r.reply) }
                    RelayState.TimedOut -> return Result.Failed("no answer in time", true)
                    RelayState.Waiting -> {}
                }
            }
        } catch (e: InterruptedException) {
            return Result.Failed("stopped", false)
        } catch (e: Exception) {
            return Result.Failed(e.javaClass.simpleName, false)
        } finally {
            cover.hide()
            running = false
        }
    }

    /**
     * The Gemini app when installed (a share with the text), otherwise the Google app's assistant
     * entry. A plain share to the Google app is not used: it opens Google Search, not Gemini.
     */
    private fun entry(ctx: Context): Intent? {
        val pm = ctx.packageManager
        val candidates = listOf(
            // A fresh task, so the last chat is not on screen.
            Intent(Intent.ACTION_MAIN).setPackage(RelayTargets.GEMINI_APP).addCategory(Intent.CATEGORY_LAUNCHER).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TASK),
            Intent(Intent.ACTION_ASSIST).setPackage(RelayTargets.GOOGLE_APP),
            Intent(Intent.ACTION_VOICE_COMMAND).setPackage(RelayTargets.GOOGLE_APP),
        )
        return candidates.firstOrNull { pm.resolveActivity(it, 0) != null }?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }

    /** Ghost thinking on the dusk sky, over everything; swallows touches except its Stop. */
    private class Cover(private val ctx: Context) {
        private val wm = ctx.getSystemService(WindowManager::class.java)
        private var view: View? = null

        fun show(): Boolean = onMain {
            val dp = ctx.resources.displayMetrics.density
            val pose = MoodAnimator().also { it.set(Mood.THINKING, 0.0) }.pose(1.0)
            val col = LinearLayout(ctx).apply {
                orientation = LinearLayout.VERTICAL; gravity = Gravity.CENTER
                addView(ImageView(ctx).apply { setImageBitmap(GhostBitmaps.render(GhostFrame(SkyState.look(ctx), pose, sky = false), (140 * dp).toInt())) })
                addView(TextView(ctx).apply {
                    text = "Thinking it over…"; setTextColor(0xFFFBF3EA.toInt()); setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
                    gravity = Gravity.CENTER; setPadding(0, (16 * dp).toInt(), 0, (28 * dp).toInt())
                })
                addView(TextView(ctx).apply {
                    text = "Stop"; setTextColor(0xFFFFB547.toInt()); setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
                    setPadding((28 * dp).toInt(), (12 * dp).toInt(), (28 * dp).toInt(), (12 * dp).toInt())
                    contentDescription = "Stop"
                    setOnClickListener { stop() }
                })
            }
            val root = FrameLayout(ctx).apply {
                setBackgroundColor(0xF51D1934.toInt())
                isClickable = true // swallow touches meant for the app underneath
                addView(col, FrameLayout.LayoutParams(FrameLayout.LayoutParams.MATCH_PARENT, FrameLayout.LayoutParams.MATCH_PARENT))
            }
            val lp = WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                // Keep the screen on: the cover swallows touches, so nothing else resets the screen timeout.
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS or WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON,
                PixelFormat.TRANSLUCENT,
            )
            runCatching { wm.addView(root, lp); view = root }.isSuccess
        }

        fun hide() { onMain { view?.let { runCatching { wm.removeViewImmediate(it) } }; view = null; true } }

        private fun onMain(block: () -> Boolean): Boolean {
            if (Looper.myLooper() == Looper.getMainLooper()) return block()
            var ok = false
            val done = CountDownLatch(1)
            main.post { ok = runCatching(block).getOrDefault(false); done.countDown() }
            done.await(3, TimeUnit.SECONDS)
            return ok
        }
    }
}
