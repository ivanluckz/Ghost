package com.ghostprime.connector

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
import android.view.PixelCopy
import android.view.View
import android.view.ViewGroup
import android.view.WindowInsets
import android.view.accessibility.AccessibilityNodeInfo
import android.view.inspector.WindowInspector
import android.widget.EditText
import android.widget.HorizontalScrollView
import android.widget.ScrollView
import android.widget.TextView
import androidx.test.core.app.ActivityScenario
import androidx.test.core.app.ApplicationProvider
import org.json.JSONArray
import org.json.JSONObject
import org.junit.rules.ExternalResource
import org.robolectric.Robolectric
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ServiceController
import org.robolectric.shadows.ShadowChoreographer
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

    val app: Application get() = ApplicationProvider.getApplicationContext()
    /** The one on screen now: a new one after [look]. */
    lateinit var activity: MainActivity private set
    /** What the accessibility service sees of the app in front. */
    val service: GhostAccessibilityService get() = helper!!.get()

    override fun before() {
        look(night)
        ShadowChoreographer.setFrameDelay(Duration.ofMillis(16)) // a real screen's pace; the default draws 1000 a second
        bars(gestures = true)
        // Android 16 asks an app that targets it for a callback on Back and sends no key any more. The pretend one leaves that off.
        if (Build.VERSION.SDK_INT >= 36) ApplicationInfo::class.java.getMethod("setEnableOnBackInvokedCallback", Boolean::class.java).invoke(app.applicationInfo, true)
        // Engine and its kind live as long as the process, and one process runs many tests: hand them the new install.
        field("ctx").set(Engine, app)
        field("voice").set(Engine, null)
        Motion.loops.clear()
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
        close()
        for (who in listOf("run", "wait", "ears", "mouth")) Overlay.clear(who)
        helper?.destroy() // takes the floating ghost away
        rest()
        Engine.makeProvider = AiClient::create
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
    fun rest(ms: Long = 700) = shadowOf(Looper.getMainLooper()).idleFor(Duration.ofMillis(ms))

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

    fun close() { screen?.close(); screen = null; rest() }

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

    /** Installs another app and puts it in front for the agent: element 1 is a search field, [items] are the buttons after it. */
    fun otherApp(name: String, pkg: String, vararg items: String) {
        val main = ActivityInfo().apply { packageName = pkg; this.name = "$pkg.Main"; nonLocalizedLabel = name; exported = true }
        shadowOf(app.packageManager).addOrUpdateActivity(main)
        shadowOf(app.packageManager).addIntentFilterForActivity(ComponentName(pkg, main.name),
            IntentFilter(Intent.ACTION_MAIN).apply { addCategory(Intent.CATEGORY_LAUNCHER) })
        fun node(top: Int, set: AccessibilityNodeInfo.() -> Unit) = AccessibilityNodeInfo().apply {
            packageName = pkg; isVisibleToUser = true; setBoundsInScreen(Rect(0, top, 1000, top + 100)); set()
        }
        val root = node(0) {}
        val field = node(100) { isEditable = true; isClickable = true; hintText = "Search $name" }
        val all = listOf(field) + items.mapIndexed { i, words -> node(300 + 200 * i) { text = words; isClickable = true } }
        // What Android hands out is sealed, and only that can be acted on.
        val seal = AccessibilityNodeInfo::class.java.getMethod("setSealed", Boolean::class.java)
        for (n in all) { seal.invoke(n, true); shadowOf(root).addChild(n) }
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
    fun picture(name: String, window: View = activity.window.decorView): Bitmap {
        val b = Bitmap.createBitmap(window.width, window.height, Bitmap.Config.ARGB_8888)
        var code = -1
        val all = Rect(0, 0, window.width, window.height)
        if (Build.VERSION.SDK_INT >= 34)
            PixelCopy.request(PixelCopy.Request.Builder.ofWindow(window).setSourceRect(all).setDestinationBitmap(b).build(), Runnable::run) { code = it.status }
        else {
            require(window === activity.window.decorView) { "Only the app's own window, on this Android" }
            PixelCopy.request(activity.window, all, b, { code = it }, Handler(Looper.getMainLooper()))
        }
        rest(0)
        check(code == PixelCopy.SUCCESS) { "No picture of $name (PixelCopy says $code)" }
        val out = File("build/screens/$name.png")
        out.parentFile!!.mkdirs()
        out.outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
        return b
    }
}

/** This view and everything in it. */
fun View.all(): Sequence<View> = sequence {
    yield(this@all)
    if (this@all is ViewGroup) for (i in 0 until childCount) yieldAll(getChildAt(i).all())
}

/** The words on it that can be seen now. */
fun View.words(): List<String> = all().filterIsInstance<TextView>().filter { it.isShown }.map { it.text.toString() }.filter { it.isNotEmpty() }.toList()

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

/** Answers like Ghost-Prime on a laptop (pc-app, tools/browser-bridge.js) with a chat and its open questions, on this computer only. */
class FakeLaptop(private val chat: List<Pair<String, String>>, private val asks: List<Pair<String, String>> = emptyList()) : AutoCloseable {
    private val door = ServerSocket(0, 50, InetAddress.getLoopbackAddress())
    private val guests = CopyOnWriteArrayList<Socket>()
    val port get() = door.localPort

    init { serve { while (true) { val guest = door.accept(); guests += guest; serve { answer(guest) } } } }

    /** On its own thread, until close() hangs up on everyone. */
    private fun serve(work: () -> Unit) { thread(isDaemon = true) { try { work() } catch (_: IOException) {} } }

    private fun answer(s: Socket) {
        val asked = s.getInputStream().bufferedReader().readLine() ?: return // GET /chat?token=…&since=-1 HTTP/1.1
        val reply = when {
            "/confirm" in asked -> JSONObject().put("pending", JSONArray(asks.mapIndexed { i, (title, detail) -> JSONObject().put("id", i + 1).put("title", title).put("detail", detail) }))
            "since=-1" in asked -> JSONObject().put("seq", 1).put("mirroring", true)
                .put("messages", JSONArray(chat.map { (role, words) -> JSONObject().put("role", role).put("content", words) }))
            else -> return // nothing newer: like the real one it holds the line, until close()
        }.toString().toByteArray()
        s.getOutputStream().run {
            write("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${reply.size}\r\nConnection: close\r\n\r\n".toByteArray())
            write(reply)
        }
        s.close()
    }

    override fun close() { door.close(); guests.forEach { it.close() } }
}
