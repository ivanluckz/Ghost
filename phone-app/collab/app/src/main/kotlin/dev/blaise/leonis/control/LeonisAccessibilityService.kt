package dev.blaise.leonis.control

import android.accessibilityservice.AccessibilityService
import android.accessibilityservice.GestureDescription
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Path
import android.graphics.Rect
import android.net.Uri
import android.os.Bundle
import android.util.Base64
import android.view.Display
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import dev.blaise.leonis.remote.Bounds
import dev.blaise.leonis.remote.Frac
import dev.blaise.leonis.remote.PhoneActuator
import dev.blaise.leonis.remote.Shot
import dev.blaise.leonis.remote.SystemKey
import dev.blaise.leonis.remote.TreeSerializer
import dev.blaise.leonis.remote.TreeSnapshot
import dev.blaise.leonis.remote.UiNode
import dev.blaise.leonis.remote.scaledSize
import java.io.ByteArrayOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * v2 P7: the thin Android half of phone control. Commands arrive on the relay thread through
 * PhoneControlHandler (core/remote), which has already checked the toggle, the session and the
 * password rule; this class only reads the window and acts. Blocking waits are bounded.
 */
class LeonisAccessibilityService : AccessibilityService(), PhoneActuator {
    /** The live nodes behind the last tree's node ids. */
    @Volatile private var nodes: List<AccessibilityNodeInfo> = emptyList()
    private val shots = Executors.newSingleThreadExecutor()

    override fun onServiceConnected() {
        super.onServiceConnected()
        PhoneControl.serviceConnected(this)
    }

    override fun onUnbind(intent: Intent?): Boolean {
        PhoneControl.serviceDisconnected()
        return super.onUnbind(intent)
    }

    override fun onDestroy() {
        PhoneControl.serviceDisconnected()
        shots.shutdownNow()
        super.onDestroy()
    }

    /** Window changes feed ScreenWatch so Ghost can park; only window packages are read, no content. */
    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event == null) return
        if (event.eventType != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED && event.eventType != AccessibilityEvent.TYPE_WINDOWS_CHANGED) return
        // Our own overlay (and its menu) are windows too; they must never count as "the app in front" or as the status bar.
        val own = packageName
        val all = windows
        val pkg = all.filter { it.type == AccessibilityWindowInfo.TYPE_APPLICATION && it.root?.packageName?.toString() != own }
            .maxByOrNull { (if (it.isActive) 2 else 0) + (if (it.isFocused) 1 else 0) }?.root?.packageName?.toString()
            ?: return
        // Immersive apps hide the status bar: no system window hugging the top edge means fullscreen.
        val statusBar = all.any { w ->
            w.type == AccessibilityWindowInfo.TYPE_SYSTEM && w.root?.packageName?.toString() != own &&
                Rect().also { w.getBoundsInScreen(it) }.let { it.top == 0 && it.height() in 1 until 200 }
        }
        ScreenWatch.update(pkg, fullscreen = !statusBar)
    }

    override fun onInterrupt() {}

    private fun screen(): Rect = getSystemService(WindowManager::class.java).currentWindowMetrics.bounds

    override fun foreground(): String? = rootInActiveWindow?.packageName?.toString()

    /** Bumped by every tree(): a reader whose refs come from an older read must read again before tapping. */
    @Volatile var treeVersion = 0
        private set

    // ── Ghost's relay (design §3b): read and fill another app's window by node actions only, so a
    //    cover overlay on top does not get in the way (gestures would land on the cover).

    private fun rootsOf(pkgs: Set<String>): List<AccessibilityNodeInfo> =
        runCatching { windows.mapNotNull { w -> w.root?.takeIf { it.packageName?.toString() in pkgs } } }.getOrDefault(emptyList())

    /** Whether any window on screen belongs to one of [pkgs]. */
    fun showing(pkgs: Set<String>): Boolean = rootsOf(pkgs).isNotEmpty()

    /** The full text of every visible plain-text node in [pkgs]' windows, in tree order (not cut like the tree); buttons, chips and fields are left out. */
    fun texts(pkgs: Set<String>): List<String> {
        val out = ArrayList<String>()
        fun walk(n: AccessibilityNodeInfo, depth: Int) {
            if (out.size >= MAX_NODES || depth > MAX_DEPTH) return
            if (!n.isEditable && !n.isPassword && !n.isClickable) n.text?.toString()?.trim()?.takeIf { it.isNotEmpty() }?.let(out::add)
            for (i in 0 until n.childCount) n.getChild(i)?.takeIf { it.isVisibleToUser }?.let { walk(it, depth + 1) }
        }
        rootsOf(pkgs).forEach { walk(it, 0) }
        return out
    }

    /** Voice control's long press: the node's own long click, else a held gesture at its centre. */
    // Only the node's own long click: a held gesture on an ordinary button would click it.
    fun longPressNode(nodeId: Int): String? {
        val n = live(nodeId) ?: return GONE
        if (!n.isLongClickable) return "that item can't be long-pressed"
        return if (n.performAction(AccessibilityNodeInfo.ACTION_LONG_CLICK)) null else "the long press was not accepted"
    }

    /** A global action such as quick settings; null on success. */
    fun global(action: Int): String? = if (performGlobalAction(action)) null else "the phone refused that"

    /** Puts [text] in the first editable field of [pkgs]' windows and presses its Send button; null on success. */
    fun fillAndSend(pkgs: Set<String>, text: String): String? {
        val roots = rootsOf(pkgs).ifEmpty { return "the app is not on screen" }
        fun find(pred: (AccessibilityNodeInfo) -> Boolean): AccessibilityNodeInfo? {
            val queue = ArrayDeque(roots)
            var seen = 0
            while (queue.isNotEmpty() && seen++ < MAX_NODES) {
                val n = queue.removeFirst()
                if (n.isVisibleToUser && pred(n)) return n
                for (i in 0 until n.childCount) n.getChild(i)?.let(queue::addLast)
            }
            return null
        }
        val field = find { it.isEditable && !it.isPassword } ?: return "no text field"
        field.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
        val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
        if (!field.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) return "the field did not accept the text"
        Thread.sleep(250) // the send button appears once there is text
        val send = find { n ->
            n.isClickable && SEND.containsMatchIn(listOfNotNull(n.contentDescription, n.text, n.viewIdResourceName).joinToString(" "))
        } ?: return "no send button"
        return if (send.performAction(AccessibilityNodeInfo.ACTION_CLICK)) null else "send was not accepted"
    }

    override fun tree(maxChars: Int): TreeSnapshot? {
        val root = rootInActiveWindow ?: return null
        val live = ArrayList<AccessibilityNodeInfo>()
        fun copy(n: AccessibilityNodeInfo, depth: Int): UiNode {
            val id = live.size
            live.add(n)
            val r = Rect().also { n.getBoundsInScreen(it) }
            val kids = if (depth >= MAX_DEPTH) emptyList() else (0 until n.childCount).mapNotNull { i ->
                if (live.size >= MAX_NODES) null else n.getChild(i)?.takeIf { it.isVisibleToUser }?.let { copy(it, depth + 1) }
            }
            return UiNode(
                id = id, className = n.className?.toString() ?: "View",
                text = if (n.isPassword) null else n.text?.toString(), desc = n.contentDescription?.toString(),
                bounds = Bounds(r.left, r.top, r.right, r.bottom),
                clickable = n.isClickable || n.isLongClickable, editable = n.isEditable, password = n.isPassword,
                scrollable = n.isScrollable, checked = if (n.isCheckable) n.isChecked else null, focused = n.isFocused,
                children = kids,
            )
        }
        val tree = copy(root, 0)
        nodes = live
        treeVersion++
        val s = screen()
        return TreeSerializer.serialize(tree, root.packageName?.toString(), s.width(), s.height(), maxChars)
    }

    private fun live(id: Int): AccessibilityNodeInfo? = nodes.getOrNull(id)?.takeIf { it.refresh() }

    override fun tapNode(nodeId: Int): String? {
        val n = live(nodeId) ?: return GONE
        if (n.isClickable && n.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return null
        val r = Rect().also { n.getBoundsInScreen(it) }
        return gesture(r.exactCenterX(), r.exactCenterY(), r.exactCenterX(), r.exactCenterY(), 60)
    }

    override fun tapAt(at: Frac): String? {
        val s = screen()
        val x = (at.x * s.width()).toFloat(); val y = (at.y * s.height()).toFloat()
        return gesture(x, y, x, y, 60)
    }

    override fun swipe(from: Frac, to: Frac, durationMs: Long): String? {
        val s = screen()
        return gesture((from.x * s.width()).toFloat(), (from.y * s.height()).toFloat(), (to.x * s.width()).toFloat(), (to.y * s.height()).toFloat(), durationMs)
    }

    private fun gesture(x1: Float, y1: Float, x2: Float, y2: Float, durationMs: Long): String? {
        val path = Path().apply { moveTo(x1, y1); if (x1 != x2 || y1 != y2) lineTo(x2, y2) }
        val g = GestureDescription.Builder().addStroke(GestureDescription.StrokeDescription(path, 0, durationMs)).build()
        val done = CountDownLatch(1)
        var ok = false
        val sent = dispatchGesture(g, object : AccessibilityService.GestureResultCallback() {
            override fun onCompleted(gestureDescription: GestureDescription?) { ok = true; done.countDown() }
            override fun onCancelled(gestureDescription: GestureDescription?) { done.countDown() }
        }, null)
        if (!sent) return "the gesture could not be sent"
        if (!done.await(durationMs + 3000, TimeUnit.MILLISECONDS)) return "the gesture timed out"
        return if (ok) null else "the gesture was cancelled"
    }

    private fun target(nodeId: Int?): AccessibilityNodeInfo? =
        if (nodeId == null) rootInActiveWindow?.findFocus(AccessibilityNodeInfo.FOCUS_INPUT) else live(nodeId)

    override fun isPassword(nodeId: Int?): Boolean = target(nodeId)?.isPassword == true

    override fun type(nodeId: Int?, text: String): String? {
        val n = target(nodeId) ?: return if (nodeId == null) "no field has focus" else GONE
        if (!n.isEditable) return "that element is not a text field"
        val args = Bundle().apply { putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, text) }
        return if (n.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)) null else "the field did not accept the text"
    }

    override fun key(key: SystemKey): String? {
        val action = when (key) {
            SystemKey.BACK -> AccessibilityService.GLOBAL_ACTION_BACK
            SystemKey.HOME -> AccessibilityService.GLOBAL_ACTION_HOME
            SystemKey.RECENTS -> AccessibilityService.GLOBAL_ACTION_RECENTS
            SystemKey.NOTIFICATIONS -> AccessibilityService.GLOBAL_ACTION_NOTIFICATIONS
        }
        return if (performGlobalAction(action)) null else "the key was not accepted"
    }

    override fun openPackage(pkg: String): String? {
        val i = packageManager.getLaunchIntentForPackage(pkg) ?: return "not installed (or has no launcher screen): $pkg"
        return launch(i)
    }

    override fun openUrl(url: String): String? = launch(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addCategory(Intent.CATEGORY_BROWSABLE))

    private fun launch(i: Intent): String? = try {
        startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        Thread.sleep(600)                                         // let the window change before reporting the foreground app
        null
    } catch (e: Exception) {
        "could not open it (${e.javaClass.simpleName})"
    }

    override fun screenshot(maxPx: Int, quality: Int): Shot {
        val done = CountDownLatch(1)
        var out = Shot(error = "the screenshot timed out")
        takeScreenshot(Display.DEFAULT_DISPLAY, shots, object : AccessibilityService.TakeScreenshotCallback {
            override fun onSuccess(result: AccessibilityService.ScreenshotResult) {
                out = try {
                    val buf = result.hardwareBuffer
                    val hw = Bitmap.wrapHardwareBuffer(buf, result.colorSpace)
                    buf.close()
                    if (hw == null) Shot(error = "the screenshot could not be read") else {
                        val soft = hw.copy(Bitmap.Config.ARGB_8888, false)
                        hw.recycle()
                        val (w, h) = scaledSize(soft.width, soft.height, maxPx)
                        val scaled = if (w == soft.width && h == soft.height) soft else Bitmap.createScaledBitmap(soft, w, h, true).also { soft.recycle() }
                        val bytes = ByteArrayOutputStream().use { s -> scaled.compress(Bitmap.CompressFormat.JPEG, quality, s); s.toByteArray() }
                        scaled.recycle()
                        Shot(Base64.encodeToString(bytes, Base64.NO_WRAP), w, h)
                    }
                } catch (e: Exception) {
                    Shot(error = "the screenshot failed (${e.javaClass.simpleName})")
                }
                done.countDown()
            }

            override fun onFailure(errorCode: Int) {
                out = Shot(error = "the screenshot failed (code $errorCode${if (errorCode == AccessibilityService.ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT) ": too soon after the last one" else ""})")
                done.countDown()
            }
        })
        done.await(8, TimeUnit.SECONDS)
        return out
    }

    companion object {
        private val SEND = Regex("(?i)\\b(send|submit)\\b")
        private const val MAX_DEPTH = 40
        private const val MAX_NODES = 1500
        private const val GONE = "the element is gone; run phone.tree again"
    }
}
