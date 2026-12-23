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
    }

    override fun onServiceConnected() {
        super.onServiceConnected()
        instance = this
        GhostPet.refresh()
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event != null && event.packageName != packageName) lastChange = SystemClock.uptimeMillis()
        if (event?.eventType == AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) Lock.look()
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
    fun fieldSearches(): Boolean = searches(field() ?: return false)
    private fun searches(f: AccessibilityNodeInfo) = Asking.searches(listOf(f.hintText, id(f), f.contentDescription).joinToString(" ") { it?.toString() ?: "" })

    /** The focused field shows dots. null = there is no field. */
    fun fieldHides(): Boolean? = field()?.isPassword

    /** What is written in the boxes of this screen that don't search, a password left out. null = there is no such box. */
    fun drafts(): List<String>? = boxes().takeIf { it.isNotEmpty() }?.mapNotNull(::written)
    private fun boxes() = ArrayList<AccessibilityNodeInfo>().also { all -> root()?.let { fields(it, all) } }.filter { it.refresh() && !searches(it) } // what was typed just now counts
    private fun fields(n: AccessibilityNodeInfo, out: MutableList<AccessibilityNodeInfo>) {
        if (!n.isVisibleToUser) return
        if (n.isEditable) out += n
        kids(n).forEach { fields(it, out) }
    }
    // An empty box says its hint.
    private fun written(f: AccessibilityNodeInfo) = f.text?.toString()?.trim()?.takeIf { it.isNotEmpty() && !f.isShowingHintText && it != f.hintText?.toString()?.trim() && !f.isPassword }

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

    private fun kids(n: AccessibilityNodeInfo) = (0 until n.childCount).mapNotNull(n::getChild)
    private fun box(n: AccessibilityNodeInfo) = Rect().also(n::getBoundsInScreen)
    private fun size(r: Rect) = r.width().toLong() * r.height()
    private fun words(n: AccessibilityNodeInfo) = listOf(n.text, n.contentDescription).mapNotNull { it?.toString()?.trim() }.filter { it.isNotEmpty() }.distinct()
    private fun takesTaps(n: AccessibilityNodeInfo) = n.isClickable || n.isLongClickable || n.isEditable || n.isCheckable
    /** What its app calls it, in words: "btnSend" and "btn_send" are "btn Send" and "btn send". */
    private fun id(n: AccessibilityNodeInfo) = n.viewIdResourceName?.substringAfterLast('/')?.replace('_', ' ')?.replace(Regex("(?<=[a-z])(?=[A-Z])"), " ")

    // ---------- What a tap presses ----------

    /** What a tap presses, and what is said about it and about whatever else lies there. Without a [finger] it is pressed by itself. */
    class Target(val node: AccessibilityNodeInfo?, val x: Float, val y: Float, val finger: Boolean, private val buttons: List<Button>) {
        val name get() = buttons.firstOrNull()?.name.orEmpty()
        val question get() = buttons.firstNotNullOfOrNull(Asking::question)
        val covered get() = buttons.size > 1
    }

    fun press(t: Target, hold: Boolean = false): Boolean =
        if (t.finger) tap(t.x, t.y, holdMs = if (hold) 700 else 60) else t.node?.performAction(if (hold) AccessibilityNodeInfo.ACTION_LONG_CLICK else AccessibilityNodeInfo.ACTION_CLICK) == true

    /** What a finger at this point presses. */
    fun at(x: Float, y: Float): Target {
        val all = hits(x, y)
        return target(all.firstOrNull(::takesTaps) ?: all.firstOrNull() ?: return Target(null, x, y, true, emptyList()), all, x, y)
    }

    /** What a tap on [text] presses: first what says exactly that, then what has it somewhere in its words, then what is called so in the list. */
    fun named(text: String, hold: Boolean = false): Target? {
        if (text.isBlank()) return null
        fun says(w: String) = w.equals(text.trim(), ignoreCase = true)
        val found = root()?.findAccessibilityNodeInfosByText(text.trim()).orEmpty().sortedBy { n -> (if (n.isVisibleToUser) 0 else 2) + if (words(n).any(::says)) 0 else 1 }
        val (f, n) = found.firstNotNullOfOrNull { f -> generateSequence(f) { it.parent }.take(6).toList().run { firstOrNull { hold && it.isLongClickable } ?: firstOrNull { it.isClickable } }?.let { f to it } }
            ?: everything().firstOrNull { (n, line) -> n.isClickable && says(label(line)) }?.let { (n, _) -> n to n } ?: return null
        return if (hold && !n.isLongClickable) again(line(n, box(n))) else target(n, listOf(f), box(n).exactCenterX(), box(n).exactCenterY(), finger = false)
    }

    /** The thing that stood in the list as [was], where it is now: at its place, or where it has moved to. null = it is gone. */
    fun again(was: JSONObject): Target? {
        val b = was.getJSONArray("bounds")
        val x = (b.getInt(0) + b.getInt(2)) / 2f
        val y = (b.getInt(1) + b.getInt(3)) / 2f
        val here = hits(x, y)
        // A bar at the bottom, or a button of its own in the middle of a row, would get the finger: then what was meant is pressed by itself.
        fun meant(n: AccessibilityNodeInfo, all: List<AccessibilityNodeInfo>, x: Float, y: Float) =
            target(n, all, x, y).let { if (it.covered && it.node?.isClickable == true) target(n, listOf(n), x, y, finger = false) else it }
        fun atPlace(how: Int) = here.firstOrNull { it.refresh() && sure(was, line(it, box(it)), true) == how }?.let { meant(it, here, x, y) }
        atPlace(0)?.let { return it }
        val now = everything().groupBy({ (_, line) -> sure(was, line, false) }, { (n, _) -> n })
        if (0 !in now) atPlace(1)?.let { return it }
        val how = (0..2).firstOrNull { it in now } ?: return null
        val n = now.getValue(how).first()
        val r = box(n)
        if (now.getValue(how).any { !Rect.intersects(r, box(it)) } || !n.refresh()) return null // which of them was meant?
        val there = hits(r.exactCenterX(), r.exactCenterY())
        // Another window can lie over it, such as the keyboard or a call that comes in: a finger would press that. And a list can still be on its way.
        val free = box(n) == r && there.any { box(it) == r && sure(was, line(it, r), false) == how }
        return if (free) meant(n, there, r.exactCenterX(), r.exactCenterY()) else target(n, listOf(n), r.exactCenterX(), r.exactCenterY(), finger = false)
    }

    private fun label(n: JSONObject) = n.optString("text").ifEmpty { n.optString("desc") }
    /** Whether this line of a list is about what [was] is about. 0 = it says the same, 1 = but for a clock or a counter, 2 = the same row with another message in it, null = no. */
    private fun sure(was: JSONObject, now: JSONObject, here: Boolean): Int? {
        val field = was.optBoolean("editable")
        if (field != now.optBoolean("editable") || !here && was.optBoolean("clickable") != now.optBoolean("clickable")) return null
        fun hint(n: JSONObject) = n.optString("hint").ifEmpty { n.optString("text") }
        if (field) return if (here || hint(was) == hint(now)) 0 else null // what is written in it changes
        val a = label(was)
        val b = label(now)
        return when {
            a == b -> if (a.isNotEmpty() || here && was.optString("role") == now.optString("role")) 0 else null
            Asking.calm(a) == Asking.calm(b) -> 1
            Asking.first(a).let { it != null && it == Asking.first(b) } -> 2
            else -> null
        }
    }

    /** All that can stand in a list of this screen, and what stands there about it. */
    private fun everything(): List<Pair<AccessibilityNodeInfo, JSONObject>> {
        val lines = JSONArray()
        return ArrayList<AccessibilityNodeInfo>().also { walk(root(), lines, 1500, false, it) }.mapIndexed { i, n -> n to lines.getJSONObject(i) }
    }

    /** What lies at this point, from the top down, in the topmost window that has something there. */
    private fun hits(x: Float, y: Float, last: Boolean = false): List<AccessibilityNodeInfo> {
        fun Rect.has() = contains(x.toInt(), y.toInt())
        var late = false
        fun AccessibilityNodeInfo?.all(out: MutableList<AccessibilityNodeInfo> = ArrayList()): List<AccessibilityNodeInfo> {
            if (this == null || !isVisibleToUser) return out
            kids(this).sortedBy { it.drawingOrder }.asReversed().forEach { it.all(out) } // what is drawn last lies on top
            if (box(this).has() && (takesTaps(this) || words(this).isNotEmpty())) {
                late = late || !refresh() || !box(this).has() // once is enough: an app that hangs takes five seconds to say nothing
                if (box(this).has()) out += this
            }
            return out
        }
        // One that only runs along the edges has the whole screen for its box, and nothing in the middle: then the next one counts.
        val found = runCatching { windows }.getOrNull().orEmpty().asSequence().filter { it.type != AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY && Rect().also(it::getBoundsInScreen).has() }
            .map { it.root.all() }.firstOrNull { it.isNotEmpty() } ?: root().all()
        // Android's list of what stands there is a moment old: by now something else can be in its place.
        if (!late || last) return found
        Thread.sleep(200)
        return hits(x, y, true)
    }

    /** [all]: what lies under the finger from the top down, or without a finger the words that this was found by. */
    private fun target(n: AccessibilityNodeInfo, all: List<AccessibilityNodeInfo>, x: Float, y: Float, finger: Boolean = true): Target {
        // Plain text takes no tap: what it stands in does, or what lies over it.
        val main = generateSequence(n) { it.parent }.take(8).firstOrNull(::takesTaps) ?: all.firstOrNull(::takesTaps) ?: n
        val r = box(main)
        // What lies on top of it gets the finger. A web page doesn't say what that is.
        val top = if (!finger) emptyList() else (if (main.drawingOrder == 0) all else all.takeWhile { box(it) != r }).filter { takesTaps(it) && !box(it).contains(r) }
        val texts = all.filterNot(::takesTaps).flatMap(::words)
        val boxes = boxes()
        return Target(main, x, y, finger, (listOf(main) + top).map { button(it, texts, boxes) })
    }

    private fun button(n: AccessibilityNodeInfo, texts: List<String>, boxes: List<AccessibilityNodeInfo>): Button {
        val r = box(n)
        val inside = if (words(n).isEmpty()) pieces(n) else emptyList()
        // With that much in it, it is a page and not a button: only what is written under the finger counts.
        val own = words(n) + if (inside.size > 8) texts else listOf(inside.joinToString("\n")).filter(String::isNotEmpty)
        // An icon can be described by the box it sits in, if that is hardly larger.
        val outside = generateSequence(n.parent) { it.parent }.take(3).takeWhile { size(box(it)) <= 3 * size(r) }.flatMap(::words)
        return Button(own + outside, id(n).orEmpty(), n.className?.endsWith("Button") == true, n.isEditable, n.isCheckable,
            boxes.takeIf { it.isNotEmpty() }?.mapNotNull(::written), boxes.any { written(it) != null && nextTo(r, box(it)) }) { around(n) }
    }

    /** To the side of the box with room for two other icons between them, or right below it. */
    private fun nextTo(r: Rect, f: Rect) = r.centerY() in f.top..f.bottom && maxOf(r.left - f.right, f.left - r.right) <= 3 * r.width() ||
        r.top - f.bottom in -r.height()..r.height() && r.centerX() in f.left..f.right

    /** The words above and around it: those of the smallest part of the screen that holds it and says more than a word. */
    private fun around(n: AccessibilityNodeInfo): String {
        var said = emptyList<String>()
        for (p in generateSequence(n.parent) { it.parent }.take(6)) {
            said = pieces(p, links = true)
            if (said.any { ' ' in it }) break
        }
        return said.joinToString(" ").take(600)
    }

    /** The words inside something, piece by piece; stops at the next button, which speaks for itself. [links]: a long text with a link in it is none. */
    private fun pieces(n: AccessibilityNodeInfo, links: Boolean = false, out: MutableList<String> = ArrayList()): List<String> {
        for (k in kids(n)) {
            if (out.size >= 30 || !k.isVisibleToUser || k.isClickable && !(links && (k.text?.length ?: 0) > 40)) continue
            words(k).firstOrNull()?.let { out += it }
            pieces(k, links, out)
        }
        return out
    }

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

    fun shot(): Shot = small(screen())

    /** Needs no screen capture permission (Android 11+). Call off the main thread. */
    fun screen(): Bitmap {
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
            bmp?.let { return it }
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
    private fun walk(node: AccessibilityNodeInfo?, out: JSONArray, max: Int, told: Boolean, nodes: MutableList<AccessibilityNodeInfo>? = null) {
        if (node == null || out.length() >= max || !node.isVisibleToUser) return
        val says = words(node).isNotEmpty()
        var below = told
        if (control(node) || !told && says) {
            val r = box(node)
            if (r.width() > 0 && r.height() > 0) {
                val o = line(node, r)
                if (!says && o.has("text")) below = true
                out.put(o)
                nodes?.add(node)
            }
        }
        for (i in 0 until node.childCount) walk(node.getChild(i), out, max, below, nodes)
    }

    private fun control(n: AccessibilityNodeInfo) = n.isClickable || n.isEditable || n.isCheckable

    private fun line(node: AccessibilityNodeInfo, r: Rect): JSONObject {
        val o = JSONObject()
        val text = node.text?.toString()?.trim()
        val desc = node.contentDescription?.toString()?.trim()
        if (!text.isNullOrEmpty() && (desc.isNullOrEmpty() || text.any(Char::isLetterOrDigit))) o.put("text", text.take(120)) // an arrow that is described as "Send" says "Send"
        if (!desc.isNullOrEmpty()) o.put("desc", desc.take(120))
        if (control(node) && text.isNullOrEmpty() && desc.isNullOrEmpty()) {
            val inside = pieces(node).joinToString(" · ")
            if (inside.isNotEmpty()) o.put("text", inside.take(120))
            else id(node)?.let { o.put("desc", it) }
        }
        if (node.isEditable) node.hintText?.toString()?.let { if (it != text) o.put("hint", it.take(60)) }
        node.className?.toString()?.substringAfterLast('.')?.let { if (it.isNotEmpty()) o.put("role", it) }
        o.put("bounds", JSONArray(listOf(r.left, r.top, r.right, r.bottom)))
        if (node.isClickable) o.put("clickable", true)
        if (node.isEditable) o.put("editable", true)
        if (node.isCheckable) o.put("checked", node.isChecked)
        return o
    }
}
