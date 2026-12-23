package com.ghostprime.connector

import android.Manifest
import android.content.ComponentName
import android.content.Context
import android.content.IntentFilter
import android.content.pm.ApplicationInfo
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.Shader
import android.graphics.Typeface
import android.os.Bundle
import android.os.SystemClock
import android.speech.RecognitionService
import android.speech.SpeechRecognizer
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.widget.EditText
import android.widget.TextView
import org.json.JSONArray
import org.robolectric.RuntimeEnvironment
import org.robolectric.Shadows.shadowOf
import org.robolectric.shadows.ShadowSpeechRecognizer
import java.io.File
import java.util.concurrent.LinkedBlockingQueue

/**
 * Another app, light or dark, to lay the windows over that float: nothing in it but what is hard to read over. The pictures the tests take of a
 * window are see-through where it is. Where a window goes is worked out here from what it asked for, the way Android does it.
 */
class OtherApp(private val phone: Phone) {
    private val screen get() = phone.service.getSystemService(WindowManager::class.java).currentWindowMetrics
    private val night get() = !phone.app.resources.getBoolean(R.bool.gp_light_bars)

    /** What floats now, over both of them: app/build/screens/floating-[name]-(night|day)-on-(light|dark).png */
    fun look(name: String, windows: List<View> = phone.windows) {
        val shots = windows.filter { it.visibility == View.VISIBLE }.map { phone.shot(it) to place(it) }
        for (light in listOf(true, false)) keep(over(page(light), shots), "floating-$name-${if (night) "night" else "day"}-on-${if (light) "light" else "dark"}")
    }

    /** One flat colour instead, for the worst case. */
    fun flat(colour: Int, vararg windows: View) =
        over(Bitmap.createBitmap(screen.bounds.width(), screen.bounds.height(), Bitmap.Config.ARGB_8888).apply { eraseColor(colour) }, windows.map { phone.shot(it) to place(it) })

    private fun over(b: Bitmap, shots: List<Pair<Bitmap, Rect>>) = b.also { val on = Canvas(b); for ((shot, at) in shots) on.drawBitmap(shot, at.left.toFloat(), at.top.toFloat(), null) }

    private fun keep(b: Bitmap, name: String) = File("build/screens/$name.png").apply { parentFile!!.mkdirs() }.outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }

    /** Where Android puts this window on the screen. */
    fun place(w: View): Rect {
        val p = w.layoutParams as WindowManager.LayoutParams
        val room = Rect(screen.bounds)
        val bars = p.fitInsetsTypes and WindowInsets.Type.ime().inv()
        if (bars != 0 && p.flags and WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN == 0) {
            val i = screen.windowInsets.getInsetsIgnoringVisibility(bars)
            room.set(i.left, i.top, room.right - i.right, room.bottom - i.bottom)
        }
        val at = Rect()
        Gravity.apply(p.gravity, w.width, w.height, room, p.x, p.y, at)
        return at
    }

    /** Words in this window that would be hard to read over a white app or over a black one. Not those that are partly scrolled away: other
     *  things are in their place. */
    fun faint(w: View, least: Double = 4.5): List<String> {
        val was = w.background
        val words = w.all().filterIsInstance<TextView>().filter { it.isShown && Rect().let { r -> it.getGlobalVisibleRect(r) && r == it.place() } }.toList().toTypedArray()
        return listOf(Color.WHITE, Color.BLACK).flatMap { w.setBackgroundColor(it); phone.faint(*words, least = least) }.also { w.background = was }
    }

    private fun page(light: Boolean): Bitmap {
        val w = screen.bounds.width(); val h = screen.bounds.height()
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        val on = Canvas(b)
        val dp = phone.app.resources.displayMetrics.density
        val ink = if (light) 0xFF16181D.toInt() else 0xFFECEEF2.toInt()
        val grey = if (light) 0xFF5F6672.toInt() else 0xFF9AA1AD.toInt()
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        fun box(x: Float, y: Float, bw: Float, bh: Float, r: Float, colour: Int, to: Int = colour) {
            p.shader = LinearGradient(x * dp, y * dp, (x + bw) * dp, (y + bh) * dp, colour, to, Shader.TileMode.CLAMP)
            on.drawRoundRect(x * dp, y * dp, (x + bw) * dp, (y + bh) * dp, r * dp, r * dp, p)
            p.shader = null
        }
        fun words(s: String, x: Float, y: Float, size: Float, colour: Int, bold: Boolean = false) {
            p.color = colour; p.textSize = size * dp; p.typeface = if (bold) Typeface.DEFAULT_BOLD else Typeface.DEFAULT
            on.drawText(s, x * dp, y * dp, p)
        }
        on.drawColor(if (light) Color.WHITE else 0xFF101216.toInt())
        val wide = w / dp
        words("12:41", 22f, 18f, 14f, ink, true)
        words("Trails near you", 18f, 66f, 26f, ink, true)
        box(16f, 82f, wide - 32, 44f, 22f, if (light) 0xFFEEF0F3.toInt() else 0xFF22252C.toInt())
        words("Search hikes, lakes, towns", 36f, 109f, 15f, grey)
        var y = 142f
        val pictures = listOf(0xFF1D7A5F to 0xFFBFE3A8, 0xFF2D5BD7 to 0xFF9AD3FF, 0xFFE8833A to 0xFFFFE08A, 0xFF5B2C83 to 0xFFF29BC1, 0xFF0F4C5C to 0xFF9FE3D0)
        var n = 0
        while (y * dp < h) {
            val (a, z) = pictures[n % pictures.size]
            box(16f, y, wide - 32, 148f, 18f, a.toInt(), z.toInt())
            box(16f + (wide - 32) * .55f, y + 24, 78f, 78f, 39f, 0x66FFFFFF)
            words(listOf("Volcano ridge", "Lake of the two sisters", "Harvest loop", "Night market walk", "River steps")[n % 5], 18f, y + 172, 17f, ink, true)
            words("7.4 km · 3 h 10 · 412 m up · 4.8 stars from 1,204 people", 18f, y + 193, 13.5f, grey)
            words("Start at the old gate, keep left at the fork and follow the red marks.", 18f, y + 213, 13.5f, grey)
            box(wide - 96, y + 156, 78f, 32f, 16f, 0xFF2F6BFF.toInt())
            words("Start", wide - 74, y + 177, 14f, Color.WHITE, true)
            y += 236f; n++
        }
        return b
    }
}

// ---------- The windows, and what a hand does with them ----------

/** The floating ghost, while it is up. */
val Phone.ghost: View? get() = windows.firstOrNull { it.contentDescription?.startsWith("Ghost-Prime. Tap to talk") == true }
/** The card it opens into. */
val Phone.card: View? get() = windows.firstOrNull { w -> w.all().any { it is EditText } }
val Phone.pen: PenView? get() = windows.filterIsInstance<PenView>().firstOrNull()
/** The frame, captions and drawings. */
val Phone.frame: OverlayView? get() = windows.filterIsInstance<OverlayView>().firstOrNull()

/** The button that says [what], to be seen or to be heard. */
fun View.button(what: String): View = all().first { it.isShown && (it.contentDescription?.toString() == what || (it as? TextView)?.text?.toString() == what) }

/** A finger that goes down at the first of these places, over the others, and up at the last. It takes [ms]. [what] else it can be than down. */
fun View.finger(vararg way: Pair<Float, Float>, ms: Long = 40, up: Boolean = true, what: Int = MotionEvent.ACTION_DOWN) {
    val t = SystemClock.uptimeMillis()
    fun at(what: Int, i: Int, p: Pair<Float, Float>) = dispatchTouchEvent(MotionEvent.obtain(t, t + ms * i / way.size, what, p.first, p.second, 0))
    at(what, 0, way[0])
    for (i in 1 until way.size) at(MotionEvent.ACTION_MOVE, i, way[i])
    if (up) at(MotionEvent.ACTION_UP, way.size, way.last())
}

/** Puts the phone on its side, or upright again. */
fun Phone.turn(side: Boolean) {
    RuntimeEnvironment.setQualifiers(if (side) "+w891dp-h411dp-land" else "+w411dp-h891dp-port")
    service.onConfigurationChanged(service.resources.configuration)
    // Android gives a window that fills the screen its new size by itself. The phone of the tests has to be told.
    frame?.let { service.getSystemService(WindowManager::class.java).updateViewLayout(it, it.layoutParams) }
    rest(300)
}

/** An installed speech recogniser, so that Ghost-Prime can listen. */
fun Phone.speech() {
    shadowOf(app).grantPermissions(Manifest.permission.RECORD_AUDIO)
    val pm = shadowOf(app.packageManager)
    pm.addOrUpdateService(ServiceInfo().apply { packageName = "speech"; name = "speech.Recognizer"; applicationInfo = ApplicationInfo().apply { packageName = "speech" } })
    pm.addIntentFilterForService(ComponentName("speech", "speech.Recognizer"), IntentFilter(RecognitionService.SERVICE_INTERFACE))
}

/** Somebody says this into it. With [end] false they aren't done yet. */
fun Phone.says(words: String, end: Boolean) {
    val said = Bundle().apply { putStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION, arrayListOf(words)) }
    shadowOf(ShadowSpeechRecognizer.getLatestSpeechRecognizer()).run { triggerOnRmsChanged(8f); if (end) triggerOnResults(said) else triggerOnPartialResults(said) }
}

/** An AI that thinks until the test gives it its next [turns]. */
class SlowAi : Provider {
    val turns = LinkedBlockingQueue<Turn>()
    override val history = JSONArray()
    override fun user(text: String, image: String?) {}
    override fun call(system: String, tools: List<ToolDef>, wait: (Long, String) -> Unit): Turn { while (true) { turns.poll()?.let { return it }; wait(10, "") } }
    override fun results(results: List<ToolResult>) {}
}
