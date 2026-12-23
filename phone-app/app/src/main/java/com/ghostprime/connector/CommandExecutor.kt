package com.ghostprime.connector

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import android.util.Base64
import org.json.JSONObject
import java.io.ByteArrayOutputStream

// Maps the bridge's command names (the same vocabulary scripts/fake-phone.mjs proved) onto real
// Android capabilities. Runs on the bridge worker thread; throws are reported back as { ok:false }.
object CommandExecutor {
    /** There the user decides who may connect to this phone and what the laptop may do. An AI that could press its buttons would answer itself. */
    const val OURS = "That is Ghost-Prime's own screen. Only the user may use it."

    fun execute(ctx: Context, cmd: String, args: JSONObject): JSONObject = when (cmd) {
        "screenshot" -> screenshot()
        "uiDump" -> a11y().dumpTree()
        "tap" -> tap(args)
        "swipe" -> swipe(args)
        "type" -> type(args)
        "key" -> key(args)
        "openApp" -> openApp(ctx, args)
        "info" -> info()
        else -> throw IllegalArgumentException("unknown command: $cmd")
    }

    private fun a11y() = GhostAccessibilityService.instance
        ?: throw IllegalStateException("Accessibility service off — enable Ghost-Prime in Settings → Accessibility")

    private fun screenshot(): JSONObject {
        // The accessibility service needs no grant for it, and sees a phone that lies on its side as it is. Android takes the
        // grant for the screen capture back when the phone locks (seen in 16).
        GhostAccessibilityService.instance?.let { return picture(it.screen()) }
        val svc = ScreenCaptureService.instance?.takeIf { ScreenCaptureService.isReady() }
            ?: throw IllegalStateException("the phone can't show its screen: turn on Accessibility for Ghost-Prime there, or grant screen capture on its Connection tab")
        val img = svc.capture() ?: throw IllegalStateException("couldn't grab a frame")
        val (w, h) = svc.size()
        return JSONObject().put("image", img).put("w", w).put("h", h)
    }

    /** The laptop hands it to its AI as a PNG, and counts its taps in these pixels. */
    internal fun picture(b: Bitmap): JSONObject {
        val png = ByteArrayOutputStream().also { b.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        return JSONObject().put("image", "data:image/png;base64," + Base64.encodeToString(png, Base64.NO_WRAP)).put("w", b.width).put("h", b.height)
    }

    private fun tap(args: JSONObject): JSONObject {
        notOurs()
        if (args.has("text")) {
            val t = a11y().named(args.getString("text")) ?: return JSONObject().put("ok", false)
            mayPress(t, args.getString("text"))
            return JSONObject().put("ok", a11y().press(t))
        }
        val x = args.optDouble("x", -1.0)
        val y = args.optDouble("y", -1.0)
        if (x < 0 || y < 0) throw IllegalArgumentException("tap needs x,y (pixels) or text")
        val t = a11y().at(x.toFloat(), y.toFloat())
        mayPress(t)
        return JSONObject().put("ok", a11y().press(t)).put("x", x).put("y", y)
    }

    private fun swipe(args: JSONObject): JSONObject {
        val x1 = args.optDouble("x1").toFloat()
        val y1 = args.optDouble("y1").toFloat()
        val x2 = args.optDouble("x2").toFloat()
        val y2 = args.optDouble("y2").toFloat()
        // A finger that hardly moves presses what is under it, and one that goes across it slides "Slide to pay". Up and down only scrolls.
        val across = kotlin.math.abs(x2 - x1)
        val along = kotlin.math.abs(y2 - y1)
        if (across >= along || across + along < 40) {
            val t = a11y().at(x1, y1)
            if (t.node != null && android.graphics.Rect().also(t.node::getBoundsInScreen).contains(x2.toInt(), y2.toInt())) { notOurs(); mayPress(t) }
        }
        return JSONObject().put("ok", a11y().swipe(x1, y1, x2, y2, args.optLong("durationMs", 300)))
    }

    private fun notOurs() { if (a11y().run { front() == packageName }) throw IllegalStateException(OURS) }

    /** The laptop asks its user before it taps a name that sends, pays or deletes. What lies at a point, or behind half of a name, only this phone knows. */
    private fun mayPress(t: GhostAccessibilityService.Target, said: String = "") {
        if (t.node?.packageName == a11y().packageName) throw IllegalStateException(OURS)
        val q = t.question ?: return
        if (q.label.isEmpty()) throw IllegalStateException("That button has no name to ask the user about, and next to it stands something that is written but not sent. Only the user may press it.")
        // An OK or a Share only asks because of what stands around it. The laptop doesn't know that, and would ask for neither.
        if (Asking.tells(q.label, q.label) && !Asking.tells(said, q.label)) throw IllegalStateException("That is \"${q.label.take(120)}\". Tap it by its whole text, so that the user is asked first.")
    }

    private fun type(args: JSONObject): JSONObject {
        notOurs()
        return JSONObject().put("ok", a11y().typeText(args.optString("text", "")))
    }

    private fun key(args: JSONObject): JSONObject {
        val svc = a11y()
        val ok = when (args.optString("key", "").lowercase()) {
            "back" -> svc.back()
            "home" -> svc.home()
            "recents", "overview" -> svc.recents()
            else -> throw IllegalArgumentException("key must be back | home | recents")
        }
        return JSONObject().put("ok", ok)
    }

    private fun openApp(ctx: Context, args: JSONObject): JSONObject {
        a11y() // Android blocks background launches without the accessibility service: fail clearly instead of "ok"
        val pkg = args.optString("package", "")
        val url = args.optString("url", "").trim()
        if (url.startsWith("ghostprime:", ignoreCase = true)) throw IllegalArgumentException("This link connects the phone to a computer. Only the user may open it.")
        return when {
            url.isNotEmpty() -> {
                ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                JSONObject().put("ok", true).put("url", url)
            }
            pkg.isNotEmpty() -> {
                val i = ctx.packageManager.getLaunchIntentForPackage(pkg)
                    ?: throw IllegalArgumentException("app not installed: $pkg")
                ctx.startActivity(i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                JSONObject().put("ok", true).put("app", pkg)
            }
            else -> throw IllegalArgumentException("openApp needs 'package' or 'url'")
        }
    }

    private fun info(): JSONObject = JSONObject()
        .put("a11y", GhostAccessibilityService.isReady())
        .put("screen", GhostAccessibilityService.isReady() || ScreenCaptureService.isReady())
        .put("name", Prefs.deviceName())
}
