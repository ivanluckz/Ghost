package com.ghostprime.connector

import android.animation.ValueAnimator
import android.app.Activity
import android.app.Application
import android.content.ComponentName
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ActivityInfo
import android.content.pm.ApplicationInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Insets
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.accessibility.AccessibilityNodeInfo
import android.view.animation.AnimationUtils
import android.view.inspector.WindowInspector
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import android.widget.Spinner
import android.widget.TextView
import androidx.core.graphics.ColorUtils
import androidx.core.view.WindowCompat
import androidx.lifecycle.Lifecycle
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import org.json.JSONArray
import org.json.JSONObject
import org.junit.rules.ExternalResource
import org.robolectric.Robolectric
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.android.controller.ServiceController
import org.robolectric.shadows.ShadowChoreographer
import org.robolectric.shadows.ShadowDialog
import org.robolectric.shadows.ShadowTextToSpeech
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.Socket
import java.time.Duration
import java.util.concurrent.CopyOnWriteArrayList
import kotlin.concurrent.thread
import kotlin.math.max

/**
 * A phone on this computer with a fresh install of the real app, for one test:
 *
 *     @get:Rule val phone = Phone()
 *     @Test fun home() { phone.open(); phone.picture("home") } // → app/build/screens/home.png
 *
 * Nothing leaves the computer: the AI and the laptop are stand-ins ([FakeAi], [FakeLaptop]), and the microphone and
 * "Hey Ghost" stay off. Time stands still between calls; [rest] and [until] let it pass.
 */
class Phone(private val night: Boolean = true) : ExternalResource() {
    private var screen: ActivityScenario<MainActivity>? = null
    private var helper: ServiceController<GhostAccessibilityService>? = null
    private var empty: ActivityController<Activity>? = null

    val app: Application get() = ApplicationProvider.getApplicationContext()
    /** The one on screen now: a new one after [look]. */
    lateinit var activity: MainActivity private set
    /** What the accessibility service sees of the app in front. */
    val service: GhostAccessibilityService get() = helper!!.get()

    override fun before() {
        // Every test starts its clock at zero again. Android's clock for animations never goes back by itself, only when it is asked for
        // outside a frame. Without this a glide would begin when the longest test so far ended.
        AnimationUtils.currentAnimationTimeMillis()
        look(night)
        ShadowChoreographer.setFrameDelay(Duration.ofMillis(FRAME)) // a real screen's pace; the default draws 1000 a second
        bars(gestures = true)
        // Android 16 asks an app that targets it for a callback on Back and sends no key any more. The pretend one leaves that off.
        if (Build.VERSION.SDK_INT >= 36) ApplicationInfo::class.java.getMethod("setEnableOnBackInvokedCallback", Boolean::class.java).invoke(app.applicationInfo, true)
        // Engine and its kind live as long as the process, and one process runs many tests: hand them the new install.
        field("ctx").set(Engine, app)
        field("voice").set(Engine, null)
        Motion.loops.clear()
        Glass.canBlur = true // a good phone, so that the pictures show the whole glass
        Glass.canShade = null
        Glass.settle(app)
        BridgeService.active = false
        BridgeService.connected = false
        BridgeService.lastError = ""
        AiClient.open = { error("A test must not use the internet: $it") }
        Engine.makeProvider = { _, _, _, _ -> error("This test has no AI. Give it one with phone.ai(…).") }
    }

    override fun after() {
        Engine.stopAll()
        until("the task to end") { !Engine.running }
        Engine.newChat()
        ShadowDialog.getShownDialogs().forEach { it.dismiss() } // Android closes them with their screen, this phone doesn't
        close()
        animations(true)
        ShadowChoreographer.setPaused(false)
        for (who in listOf("run", "wait", "ears", "mouth")) Overlay.clear(who)
        helper?.destroy() // takes the floating ghost away
        rest()
        Engine.makeProvider = AiClient::create
        // Both live as long as the process. With somebody left over from this test, the next one wouldn't hear of its own screen and lock.
        for (o in listOf(Screen, Lock)) {
            val left = o.javaClass.getDeclaredField("all").apply { isAccessible = true }.get(null) as MutableCollection<*>
            val who = left.map { it!!.javaClass.name }
            left.clear()
            check(who.isEmpty()) { "Still listening to ${o.javaClass.simpleName} after the test: $who" }
        }
    }

    private fun field(name: String) = Engine::class.java.getDeclaredField(name).apply { isAccessible = true }

    /** The status bar and the navigation bar. A Robolectric phone has neither until it is told so, by a class that isn't public. */
    fun bars(gestures: Boolean) {
        val c = Class.forName("org.robolectric.shadows.SystemUi")
        fun kind(name: String) = c.getField(name).apply { isAccessible = true }.get(null)
        val ui = c.getMethod("systemUiForDefaultDisplay").apply { isAccessible = true }.invoke(null)
        c.methods.first { it.name == "setBehavior" }.apply { isAccessible = true }
            .invoke(ui, kind("STANDARD_STATUS_BAR"), kind(if (gestures) "GESTURAL_NAVIGATION" else "THREE_BUTTON_NAVIGATION"))
    }

    // ---------- Time ----------

    /** Lets [ms] pass, so animations end and posted work runs. */
    fun rest(ms: Long = 700) {
        val main = shadowOf(Looper.getMainLooper())
        if (!ShadowChoreographer.isPaused()) return main.idleFor(Duration.ofMillis(ms))
        repeat((ms / FRAME).toInt()) { main.idleFor(Duration.ofMillis(FRAME)); main.idle() }
        main.idle()
    }

    /** What was read aloud since the last call. */
    fun aloud(): String? {
        rest()
        val tts = shadowOf(ShadowTextToSpeech.getLastTextToSpeechInstance() ?: return null)
        tts.onInitListener.onInit(TextToSpeech.SUCCESS)
        rest()
        return tts.lastSpokenText.also { tts.clearLastSpokenText() }
    }

    /** From now on one frame comes every 16 ms, so that a test can look at an animation while it runs. Without this the first [rest]
     *  runs all of it, however short. */
    fun slowly() = ShadowChoreographer.setPaused(true)

    /** Lets time pass, for the app and for its own threads, until [ready]. */
    fun until(what: String, ready: () -> Boolean) {
        val end = System.nanoTime() + 20_000_000_000
        while (!ready()) {
            check(System.nanoTime() < end) { "Waited too long for $what" }
            rest(48)
            touch()
            Thread.sleep(2)
        }
    }

    private var touched = 0

    /** The agent's taps and swipes reach the screen. */
    private fun touch() {
        val all = shadowOf((helper ?: return).get()).gesturesDispatched
        while (touched < all.size) all[touched++].let { it.callback()?.onCompleted(it.description()) }
    }

    /** Settings → Accessibility → Remove animations. */
    fun animations(on: Boolean) { ValueAnimator::class.java.getMethod("setDurationScale", Float::class.java).invoke(null, if (on) 1f else 0f) }

    // ---------- The app ----------

    fun open(): MainActivity {
        screen = ActivityScenario.launch(MainActivity::class.java)
        screen!!.onActivity { activity = it }
        rest()
        return activity
    }

    /** Switches the phone to Night or Day, with everything that is open. */
    fun look(night: Boolean) {
        // With the size of the screen (src/test/resources/robolectric.properties), or it comes back a dp smaller every time.
        val size = if (app.resources.configuration.orientation == Configuration.ORIENTATION_LANDSCAPE) "w891dp-h411dp" else "w411dp-h891dp"
        RuntimeEnvironment.setQualifiers("+$size-${if (night) "night" else "notnight"}")
        helper?.get()?.let { it.onConfigurationChanged(it.resources.configuration) }
        screen?.let { s -> s.recreate(); s.onActivity { activity = it } }
        rest()
    }

    /** A screen in the app's look with nothing but [view] on it, for trying one part by itself. */
    fun show(view: View): Activity {
        val c = Robolectric.buildActivity(Activity::class.java)
        empty = c
        c.get().setTheme(R.style.Theme_GhostConnector)
        c.create()
        WindowCompat.enableEdgeToEdge(c.get().window)
        c.get().setContentView(view)
        c.start().postCreate(null).resume().visible().topActivityResumed(true)
        rest()
        return c.get()
    }

    /** Another app comes to the front, and this one stays where it was behind it. */
    fun leave() { screen!!.moveToState(Lifecycle.State.CREATED); rest() }
    fun comeBack() { screen!!.moveToState(Lifecycle.State.RESUMED); rest() }

    fun close() {
        screen?.close(); screen = null
        empty?.pause()?.stop()?.destroy(); empty = null
        rest()
    }

    fun tap(id: Int) { activity.findViewById<View>(id).performClick(); rest() }

    /** The Accessibility switch, on. */
    fun accessibility(): GhostAccessibilityService {
        helper = Robolectric.buildService(GhostAccessibilityService::class.java).create()
        GhostAccessibilityService.instance = service
        GhostPet.refresh()
        rest()
        return service
    }

    /** An API key is saved, and [ai] answers instead of the real thing. */
    fun ai(ai: Provider) {
        Prefs.saveAi(app, "gemini", "test-key", AiClient.MODELS.getValue("gemini").first())
        Engine.makeProvider = { _, _, _, _ -> ai }
    }

    fun pair(laptop: FakeLaptop) = Prefs.save(app, "127.0.0.1", laptop.port, "test")

    /** The other app's buttons that were pressed by name, in turn. */
    val pressed = CopyOnWriteArrayList<String>()

    /** Installs another app and puts it in front for the agent: element 1 is a search field, [items] are the buttons after it. */
    fun otherApp(name: String, pkg: String, vararg items: String) {
        val main = ActivityInfo().apply { packageName = pkg; this.name = "$pkg.Main"; nonLocalizedLabel = name; exported = true }
        shadowOf(app.packageManager).addOrUpdateActivity(main)
        shadowOf(app.packageManager).addIntentFilterForActivity(ComponentName(pkg, main.name),
            IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        fun AccessibilityNodeInfo.at(top: Int) = apply { packageName = pkg; isVisibleToUser = true; setBoundsInScreen(Rect(0, top, 1000, top + 100)) }
        fun node(top: Int, set: AccessibilityNodeInfo.() -> Unit) = AccessibilityNodeInfo().at(top).apply(set)
        // Robolectric has nobody to ask for words, so its answer is always none. Android finds them inside others too, in any case.
        val root = object : AccessibilityNodeInfo() {
            override fun findAccessibilityNodeInfosByText(text: String) = (0 until childCount).map { getChild(it)!! }.filter { text.lowercase() in (it.text ?: "").toString().lowercase() }
        }.at(0)
        val field = node(100) { isEditable = true; isClickable = true; hintText = "Search $name" }
        val all = listOf(field) + items.mapIndexed { i, words -> node(300 + 200 * i) { text = words; isClickable = true } }
        // What Android hands out is sealed, and only that can be acted on.
        val seal = AccessibilityNodeInfo::class.java.getMethod("setSealed", Boolean::class.java)
        for (n in all) {
            shadowOf(n).setOnPerformActionListener { action, _ -> if (action == AccessibilityNodeInfo.ACTION_CLICK) pressed += n.text.toString(); true }
            seal.invoke(n, true)
            shadowOf(root).addChild(n)
        }
        seal.invoke(root, true)
        shadowOf(service).setRootInActiveWindow(root)
    }

    // ---------- Looking ----------

    /** Every window on screen: the app's, the floating ghost's, its card's. */
    val windows: List<View> get() = WindowInspector.getGlobalWindowViews()

    /** The part of the app's window that no system bar, cutout or keyboard covers. */
    fun free(all: WindowInsets = activity.window.decorView.rootWindowInsets): Rect {
        val decor = activity.window.decorView
        val i = all.getInsets(WindowInsets.Type.systemBars() or WindowInsets.Type.displayCutout() or WindowInsets.Type.ime())
        check(i.top > 0 && i.bottom > 0) { "The phone has no bars, so there is nothing to check" }
        return Rect(i.left, i.top, decor.width - i.right, decor.height - i.bottom)
    }

    /** Tells the window about the keyboard or a cutout, the way Android does, and says what is left [free] of it. */
    fun covers(type: Int, by: Insets): Rect {
        val decor = activity.window.decorView
        val all = WindowInsets.Builder(decor.rootWindowInsets).setInsets(type, by).setVisible(type, true).build()
        decor.dispatchApplyWindowInsets(all)
        rest()
        return free(all)
    }

    /** What a window shows now, saved as app/build/screens/[name].png. Drawn by the graphics card's path, so blur and
     *  shaders are in it (view.draw(canvas) leaves them out). Before Android 14 only the app's own window can be had this way. */
    fun picture(name: String, window: View = front): Bitmap = shot(window).also { b ->
        val out = File("build/screens/$name.png")
        out.parentFile!!.mkdirs()
        out.outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    val front get() = (empty?.get() ?: activity).window.decorView

    /** The same without keeping it. */
    fun shot(window: View = front): Bitmap {
        val b = Bitmap.createBitmap(window.width, window.height, Bitmap.Config.ARGB_8888)
        var code = -1
        val all = Rect(0, 0, window.width, window.height)
        if (Build.VERSION.SDK_INT >= 34)
            PixelCopy.request(PixelCopy.Request.Builder.ofWindow(window).setSourceRect(all).setDestinationBitmap(b).build(), Runnable::run) { code = it.status }
        else {
            val own = (empty?.get() ?: activity).window
            require(window === own.decorView) { "Only the app's own window, on this Android" }
            PixelCopy.request(own, all, b, { code = it }, Handler(Looper.getMainLooper()))
        }
        rest(0)
        check(code == PixelCopy.SUCCESS) { "No picture (PixelCopy says $code)" }
        return b
    }

    /** Words in [parts] of a window that are hard to read: less than [least] to 1 between them and the worst spot behind them, wherever that
     *  comes from. 4.5 is what WCAG AA asks for. The words are taken away for one picture, so that it shows what is behind them. */
    fun faint(vararg parts: View, least: Double = 4.5): List<String> {
        val words = parts.flatMap { it.all() }.filterIsInstance<TextView>()
            .filter { it.isShown && it.isEnabled && it.layout != null && (it.text.isNotEmpty() || !it.hint.isNullOrEmpty()) }
        val colours = words.map { if (it.text.isEmpty()) it.currentHintTextColor else it.currentTextColor }
        val kept = words.map { it.textColors to it.hintTextColors }
        for (t in words) { t.setTextColor(0); t.setHintTextColor(0) }
        rest(0)
        val b = shot(parts.first().rootView)
        val all = b.pixels()
        for ((t, k) in words.zip(kept)) { t.setTextColor(k.first); t.setHintTextColor(k.second) }
        rest(0)
        return words.zip(colours).mapNotNull { (t, colour) ->
            val at = t.place()
            val x = at.left + t.totalPaddingLeft - t.scrollX; val y = at.top + t.totalPaddingTop - t.scrollY
            var worst = 21.0
            for (i in 0 until t.layout.lineCount) {
                val feet = y + t.layout.getLineBaseline(i) // letters reach three quarters of their size above it, and a fifth below
                val line = Rect(x + t.layout.getLineLeft(i).toInt(), feet - (t.textSize * .75f).toInt(), x + t.layout.getLineRight(i).toInt(), feet + (t.textSize * .2f).toInt())
                if (!line.intersect(at) || !line.intersect(0, 0, b.width, b.height)) continue
                val seen = HashSet<Int>()
                for (py in line.top until line.bottom step 2) for (px in line.left until line.right step 2) seen += all[py * b.width + px]
                for (p in seen) worst = minOf(worst, ColorUtils.calculateContrast(ColorUtils.compositeColors(colour, p), p))
            }
            if (worst < least) "${t.name()}: %.2f".format(worst) else null
        }
    }
}

private const val FRAME = 16L

/** Every pixel, row by row. Much faster than asking for one at a time. */
fun Bitmap.pixels() = IntArray(width * height).also { getPixels(it, 0, width, 0, 0, width, height) }

/** This view and everything in it. */
fun View.all(): Sequence<View> = sequence {
    yield(this@all)
    if (this@all is ViewGroup) for (i in 0 until childCount) yieldAll(getChildAt(i).all())
}

/** The words on it that can be seen now. */
fun View.words(): List<String> = all().filterIsInstance<TextView>().filter { it.isShown }.map { it.text.toString() }.filter { it.isNotEmpty() }.toList()

/** The list a label stands over. A screen reader finds it the same way. */
fun View.list(label: String): Spinner = findViewById(all().filterIsInstance<TextView>().first { it.isShown && it.text.toString() == label }.labelFor)

/** Where it is in its window. */
fun View.place() = IntArray(2).also { getLocationInWindow(it) }.let { (x, y) -> Rect(x, y, x + width, y + height) }

private fun View.scrolls() = this is ScrollView || this is HorizontalScrollView
private val View.scroller: View? get() = generateSequence(parent as? View) { it.parent as? View }.firstOrNull { it.scrolls() }
private fun View.name() = "${javaClass.simpleName} \"${(this as? TextView)?.text?.ifEmpty { hint } ?: contentDescription ?: ""}\" at ${place().toShortString()}"

/** What can't be read or tapped because it isn't wholly inside [free], the part of the window that no bar, cutout or
 *  keyboard covers. What scrolls may pass behind them, as long as its end can be scrolled clear. */
fun View.covered(free: Rect): List<String> {
    val seen = all().filter { it.isShown && it.width > 0 && it.height > 0 }
    return seen.filter { (it is TextView || it.isClickable) && it.scroller == null && !free.contains(it.place()) }.map { it.name() }.toList() +
        seen.filterIsInstance<ScrollView>().mapNotNull { s ->
            val end = s.getChildAt(0)
            val left = max(0, end.height + s.paddingTop + s.paddingBottom - s.height) - s.scrollY // still to scroll
            val bottom = end.place().bottom - left
            if (bottom > free.bottom) "the end of ${s.name()}, at $bottom" else null
        }
}

/** What can be tapped, but is smaller than the 48 dp of a fingertip or has no name for TalkBack. (A text you can only select isn't meant.) */
fun View.awkward(): List<String> = all().filter { it.isShown && it.isClickable && it.isEnabled && it.width > 0 && it.height > 0 && (it as? TextView)?.isTextSelectable != true }.filter { v ->
    val least = (48 * v.resources.displayMetrics.density).toInt()
    val words = v.contentDescription ?: (v as? TextView)?.run { text.ifEmpty { hint } } ?: v.words().joinToString()
    v.width < least || v.height < least || words.isNullOrBlank()
}.map { it.name() }.toList()

/** Texts that don't fit: shortened with "…", larger than their view, or cut off by what is around them. */
fun View.cut(): List<String> = all().filterIsInstance<TextView>().filter { it.isShown && it.text.isNotEmpty() && it.layout != null }.filter { t ->
    val l = t.layout
    val lines = 0 until l.lineCount
    val r = Rect()
    lines.any { l.getEllipsisCount(it) > 0 } ||
        t !is EditText && (l.height > t.height - t.compoundPaddingTop - t.compoundPaddingBottom + 1 || lines.any { l.getLineMax(it) > t.width - t.compoundPaddingLeft - t.compoundPaddingRight + 1 }) ||
        t.scroller == null && (!t.getGlobalVisibleRect(r) || r.height() < t.height || r.width() < t.width)
}.map { it.name() }.toList()

/** Says what the test tells it to, one [Turn] per call. */
class FakeAi(vararg turns: Turn) : Provider {
    private val turns = ArrayDeque(turns.asList())
    /** Everything it was given: requests and what the tools answered. */
    val given = CopyOnWriteArrayList<String>()
    override val history = JSONArray()
    override fun user(text: String, image: String?) { given += text }
    override fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit) = turns.removeFirst()
    override fun results(results: List<ToolResult>) { results.forEach { given += it.text } }
}

/** A tool call for [FakeAi]: use("tap", "text" to "Search"). */
fun use(tool: String, vararg args: Pair<String, Any>) = ToolCall("t${System.nanoTime()}", tool, JSONObject(args.toMap()))

/** Answers like Ghost-Prime on a laptop (pc-app, tools/browser-bridge.js) with a chat and its open questions, over the locked line, on this computer only. */
open class FakeLaptop(private val chat: List<Pair<String, String>>, asks: List<Pair<String, String>> = emptyList(), private val mirroring: Boolean = true, private val token: String = "test") : AutoCloseable {
    private val door = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
    private val guests = CopyOnWriteArrayList<Socket>()
    private val open = CopyOnWriteArrayList(asks.mapIndexed { i, (title, detail) -> JSONObject().put("id", i + 1).put("title", title).put("detail", detail) })
    val port get() = door.localPort

    /** The session it takes; another one gets this as the answer. */
    @Volatile var session: ByteArray = Line.nonce() + ByteArray(4)
    /** Everything the phone sent, as it came over the Wi-Fi. */
    val wire = ByteArrayOutputStream()
    /** What it says instead of an answer, as an HTTP status and a body. */
    @Volatile var instead: Pair<Int, ByteArray>? = null

    /** What it does after it has written down its open questions, and before it sends them. */
    @Volatile var dawdle: () -> Unit = {}

    init { serve { while (true) { val guest = door.accept(); guests += guest; serve { answer(guest) } } } }

    /** On its own thread, until close() hangs up on everyone. */
    private fun serve(work: () -> Unit) { thread(isDaemon = true) { try { work() } catch (_: IOException) {} } }

    private fun answer(s: Socket) {
        val from = s.getInputStream()
        val head = StringBuilder()
        while (!head.endsWith("\r\n\r\n")) head.append(from.read().also { if (it < 0) return }.toChar())
        // It listens to the end: hanging up with something unread can cut off its reply.
        val said = from.readNBytes(Regex("Content-Length: *(\\d+)", RegexOption.IGNORE_CASE).find(head)?.groupValues?.get(1)?.toInt() ?: 0)
        synchronized(wire) { wire.write(head.toString().toByteArray()); wire.write(said) }
        val (status, reply) = instead ?: if (!said.copyOf(16).contentEquals(session)) 409 to session else {
            val nonce = said.copyOfRange(16, 28)
            val asked = JSONObject(Line.unlock(Line.key(token, Line.TO_LAPTOP), said.copyOfRange(16, said.size), session))
            val answer = reply(asked.getString("method") + " " + asked.getString("path"), asked.optJSONObject("body")) ?: return
            200 to Line.lock(Line.key(token, Line.TO_PHONE), JSONObject().put("status", 200).put("body", answer.toString()).toString(), nonce)
        }
        s.getOutputStream().run {
            write("HTTP/1.1 $status \r\nContent-Length: ${reply.size}\r\nConnection: close\r\n\r\n".toByteArray())
            write(reply)
        }
        s.close()
    }

    protected open fun reply(asked: String, said: JSONObject?): JSONObject? = when {
        // Like the real one it first forgets the question, and then says that it has the answer.
        asked == "POST /confirm" -> { val id = said!!.getInt("id"); open.removeIf { it.getInt("id") == id }; JSONObject().put("ok", true) }
        asked == "GET /confirm" -> JSONObject().put("pending", JSONArray(open)).also { dawdle() }
        "since=-1" in asked -> JSONObject().put("seq", 1).put("mirroring", mirroring)
            .put("messages", JSONArray(chat.map { (role, words) -> JSONObject().put("role", role).put("content", words) }))
        else -> null // nothing newer: like the real one it holds the line, until close()
    }

    override fun close() { door.close(); guests.forEach { it.close() } }
}
