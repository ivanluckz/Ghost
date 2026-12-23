package com.ghostprime.connector

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.os.Bundle
import android.os.SystemClock
import android.util.Base64
import android.view.Display
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

// Cross-app control without root/adb: read the live UI tree and perform taps/swipes/typing + global
// BACK/HOME/RECENTS. A static instance lets the bridge worker call in from its own thread.
class GhostAccessibilityService : AccessibilityService() {
    companion object {
        @Volatile
        var instance: GhostAccessibilityService? = null
        fun isReady() = instance != null
        private val SEARCHY = Regex("search|find|url|address|omnibox|query|where|filter", RegexOption.IGNORE_CASE)
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        GhostPet.refresh()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event != null && event.packageName != packageName) lastChange = SystemClock.uptimeMillis()
    }
    override fun onInterrupt() {}

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        GhostPet.refresh() // Night or Day: the ghost and its card take on the new colours
    }

    override fun onDestroy() {
        instance = null
        GhostPet.refresh()
        super.onDestroy()
    }

    fun back() = performGlobalAction(GLOBAL_ACTION_BACK)
    fun home() = performGlobalAction(GLOBAL_ACTION_HOME)
    fun recents() = performGlobalAction(GLOBAL_ACTION_RECENTS)

    // Tap at absolute screen pixels via a synthesized gesture (works across apps).
    fun tap(x: Float, y: Float, timeoutMs: Long = 4000, holdMs: Long = 60): Boolean {
        GhostPet.makeWay(x, y)
        val path = Path().apply { moveTo(x, y) }
        val stroke = GestureDescription.StrokeDescription(path, 0, holdMs)
        return dispatchBlocking(GestureDescription.Builder().addStroke(stroke).build(), timeoutMs)
    }

    fun swipe(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long = 300, timeoutMs: Long = 4000): Boolean {
        GhostPet.makeWay(x1, y1)
        val path = Path().apply {
            moveTo(x1, y1)
            lineTo(x2, y2)
        }
        val stroke = GestureDescription.StrokeDescription(path, 0, durationMs.coerceIn(50, 5000))
        return dispatchBlocking(GestureDescription.Builder().addStroke(stroke).build(), timeoutMs + durationMs)
    }

    private fun dispatchBlocking(gesture: GestureDescription, timeoutMs: Long): Boolean {
        val latch = CountDownLatch(1)
        var ok = false
        val posted = dispatchGesture(gesture, object : GestureResultCallback() {
            override fun onCompleted(d: GestureDescription?) {
                ok = true
                latch.countDown()
            }

            override fun onCancelled(d: GestureDescription?) {
                ok = false
                latch.countDown()
            }
        }, null)
        if (!posted) return false
        latch.await(timeoutMs, TimeUnit.MILLISECONDS)
        return ok
    }

    private fun field(): AccessibilityNodeInfo? {
        val root = root() ?: return null
        return root.findFocus(AccessibilityNodeInfo.FOCUS_INPUT)?.takeIf { it.isEditable } ?: firstEditable(root)
    }

    /** True when Enter in the focused field only searches or opens something, rather than sending it. */
    fun fieldSearches(): Boolean {
        val f = field() ?: return false
        return SEARCHY.containsMatchIn(listOf(f.hintText, f.viewIdResourceName?.substringAfterLast('/'), f.contentDescription).joinToString(" ") { it?.toString() ?: "" })
    }

    /** The keyboard's Enter / Search / Go key. */
    fun enter(): Boolean = field()?.performAction(AccessibilityNodeInfo.AccessibilityAction.ACTION_IME_ENTER.id) == true

    // Set text on the currently focused editable field (or the first editable one found).
    fun typeText(text: String): Boolean {
        val node = field() ?: return false
        val args = Bundle().apply {
            putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text)
        }
        return node.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
    }

    /** What a tap on [text] presses, and the words on it: first what says exactly that, then what has it somewhere in its words. */
    private fun named(text: String): Pair<AccessibilityNodeInfo, String>? {
        fun words(n: AccessibilityNodeInfo) = listOf(n.text, n.contentDescription).mapNotNull { it?.toString()?.trim() }.filter { it.isNotEmpty() }.distinct()
        val found = root()?.findAccessibilityNodeInfosByText(text).orEmpty().sortedBy { n -> words(n).none { it.equals(text.trim(), ignoreCase = true) } }
        for (n in found) {
            val button = generateSequence(n) { it.parent }.take(6).firstOrNull { it.isClickable } ?: continue
            val on = words(button).ifEmpty { listOf(StringBuilder().also { gather(button, it) }.toString()) }
            return button to (on + words(n).filter { w -> on.none { w in it } }).joinToString(" · ")
        }
        return null
    }

    fun wordsOn(text: String): String? = named(text)?.second
    fun clickByText(text: String): Boolean = named(text)?.first?.performAction(AccessibilityNodeInfo.ACTION_CLICK) == true

    private fun firstEditable(node: AccessibilityNodeInfo?): AccessibilityNodeInfo? {
        if (node == null) return null
        if (node.isEditable) return node
        for (i in 0 until node.childCount) {
            val r = firstEditable(node.getChild(i))
            if (r != null) return r
        }
        return null
    }

    /** Something in an app changed at this time; [settle] waits for it to calm down. */
    @Volatile private var lastChange = 0L

    /** Waits until the screen has been quiet for a moment: far quicker than a fixed pause on a fast
     *  app, and long enough on a slow one. [max] caps screens that never rest (videos). */
    fun settle(max: Long) {
        val start = SystemClock.uptimeMillis()
        Thread.sleep(150)
        while (true) {
            val now = SystemClock.uptimeMillis()
            // Nothing yet can mean "hasn't reacted", not "finished": a slow phone needs a while to start.
            val quiet = if (lastChange > start) now - lastChange >= 220 else now - start >= 700
            if (now - start >= max || quiet) return
            Thread.sleep(40)
        }
    }

    // The app in front, also while the keyboard or one of Ghost-Prime's own overlays has the focus.
    private fun root(): AccessibilityNodeInfo? {
        val active = rootInActiveWindow
        if (active != null && (active.packageName != packageName || MainActivity.front)) return active
        return runCatching { windows.firstOrNull { it.type == AccessibilityWindowInfo.TYPE_APPLICATION }?.root }.getOrNull() ?: active
    }

    fun front(): String? = root()?.packageName?.toString()

    /** Waits until [pkg] (or, when null, any app but [before]) is in front and past its blank loading screen. Without this the AI was shown
     *  the screen from before a slow app had opened, and its next tap missed. */
    fun awaitApp(pkg: String?, before: String?, max: Long) {
        val end = SystemClock.uptimeMillis() + max
        while (SystemClock.uptimeMillis() < end) {
            val now = front()
            if ((if (pkg != null) now == pkg else now != null && now != before) && dumpTree(1).getJSONArray("nodes").length() > 0) return
            Thread.sleep(60)
        }
    }

    /** A picture of the screen as the AI gets it: small enough to send quickly on mobile data. */
    class Shot(val data: String, val scale: Float)

    /** Needs no screen capture permission (Android 11+). Call off the main thread. */
    fun shot(): Shot {
        var error = 0
        repeat(3) {
            val latch = CountDownLatch(1)
            var bmp: Bitmap? = null
            takeScreenshot(Display.DEFAULT_DISPLAY, { it.run() }, object : TakeScreenshotCallback {
                override fun onSuccess(r: ScreenshotResult) {
                    bmp = Bitmap.wrapHardwareBuffer(r.hardwareBuffer, r.colorSpace)?.copy(Bitmap.Config.ARGB_8888, false)
                    r.hardwareBuffer.close()
                    latch.countDown()
                }
                override fun onFailure(code: Int) { error = code; latch.countDown() }
            })
            latch.await(4, TimeUnit.SECONDS)
            bmp?.let { return small(it) }
            Thread.sleep(400) // Android allows only a few a second
        }
        throw IllegalStateException(if (error == ERROR_TAKE_SCREENSHOT_SECURE_WINDOW) "This app doesn't allow screenshots." else "Couldn't take a screenshot (code $error).")
    }

    private fun small(full: Bitmap): Shot {
        val scale = maxOf(1f, maxOf(full.width, full.height) / 1280f)
        val b = if (scale > 1f) Bitmap.createScaledBitmap(full, (full.width / scale).toInt(), (full.height / scale).toInt(), true) else full
        val out = ByteArrayOutputStream()
        b.compress(Bitmap.CompressFormat.JPEG, 70, out)
        return Shot(Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP), scale)
    }

    /** The words on screen under a drawing. */
    fun textIn(area: Rect): String {
        val nodes = dumpTree().getJSONArray("nodes")
        return (0 until nodes.length()).map { nodes.getJSONObject(it) }.filter {
            val b = it.getJSONArray("bounds")
            area.contains((b.getInt(0) + b.getInt(2)) / 2, (b.getInt(1) + b.getInt(3)) / 2)
        }.map { it.optString("text").ifEmpty { it.optString("desc") } }.filter { it.isNotEmpty() }.joinToString(" · ").take(600)
    }

    // Compact JSON of the interesting on-screen nodes — the structured side of the fusion.
    fun dumpTree(maxNodes: Int = 150): JSONObject {
        val nodes = JSONArray()
        val root = root()
        val pkg = root?.packageName?.toString() ?: ""
        if (root != null) walk(root, nodes, maxNodes, false)
        return JSONObject().put("package", pkg).put("nodes", nodes)
    }

    // [told]: a button above already carries these words, so plain text below it is left out. Without
    // this every list row came as one nameless button plus loose texts: long, and hard to tap right.
    private fun walk(node: AccessibilityNodeInfo?, out: JSONArray, max: Int, told: Boolean) {
        if (node == null || out.length() >= max || !node.isVisibleToUser) return
        val text = node.text?.toString()?.trim()
        val desc = node.contentDescription?.toString()?.trim()
        val control = node.isClickable || node.isEditable || node.isCheckable
        var below = told
        if (control || !told && (!text.isNullOrEmpty() || !desc.isNullOrEmpty())) {
            val r = Rect()
            node.getBoundsInScreen(r)
            if (r.width() > 0 && r.height() > 0) {
                val o = JSONObject()
                if (!text.isNullOrEmpty()) o.put("text", text.take(120))
                if (!desc.isNullOrEmpty()) o.put("desc", desc.take(120))
                if (control && text.isNullOrEmpty() && desc.isNullOrEmpty()) {
                    val inside = StringBuilder()
                    gather(node, inside)
                    if (inside.isNotEmpty()) { o.put("text", inside.toString().take(120)); below = true }
                    else node.viewIdResourceName?.substringAfterLast('/')?.let { o.put("desc", it.replace('_', ' ')) }
                }
                if (node.isEditable) node.hintText?.toString()?.let { if (it != text) o.put("hint", it.take(60)) }
                node.className?.toString()?.substringAfterLast('.')?.let { if (it.isNotEmpty()) o.put("role", it) }
                o.put("bounds", JSONArray(listOf(r.left, r.top, r.right, r.bottom)))
                if (node.isClickable) o.put("clickable", true)
                if (node.isEditable) o.put("editable", true)
                if (node.isCheckable) o.put("checked", node.isChecked)
                out.put(o)
            }
        }
        for (i in 0 until node.childCount) walk(node.getChild(i), out, max, below)
    }

    // The words inside a button that has none itself; stops at the next button, which speaks for itself.
    private fun gather(node: AccessibilityNodeInfo, sb: StringBuilder) {
        for (i in 0 until node.childCount) {
            val k = node.getChild(i) ?: continue
            if (sb.length > 120 || k.isClickable || !k.isVisibleToUser) continue
            val t = k.text?.toString()?.trim().orEmpty().ifEmpty { k.contentDescription?.toString()?.trim().orEmpty() }
            if (t.isNotEmpty()) { if (sb.isNotEmpty()) sb.append(" · "); sb.append(t) }
            gather(k, sb)
        }
    }
}
