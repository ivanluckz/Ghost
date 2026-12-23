package com.ghostprime.connector

import android.app.KeyguardManager
import android.content.Context
import android.graphics.Rect
import android.graphics.text.LineBreaker
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.GestureDetector
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity

// What "Hey Ghost" shows over the lock screen: listening, the answer, or the request to unlock. The wall, and on it one big piece of
// glass with the ghost in it.
// Only this small screen shows there, never the app itself (chats, keys, laptop control). All the
// work is WakeService's; this closes itself once there is nothing left to say.
class WakeActivity : AppCompatActivity() {
    private val ui = Handler(Looper.getMainLooper())
    private lateinit var ghost: GhostDrop
    private lateinit var title: TextView
    private lateinit var body: TextView
    private lateinit var unlock: Button
    private var scene = WakeService.Scene("")
    private var asking = false
    private val show: (WakeService.Scene) -> Unit = { render(it) }
    private val feel = { mood: Overlay.Mood?, loud: Float -> ghost.mood = mood ?: if (scene.unlock) Overlay.Mood.WAITING else null; ghost.level = loud }

    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        fun px(v: Int) = Gp.px(this, v)
        val low = resources.configuration.screenHeightDp < 480 // a phone on its side: the ghost goes beside the words
        ghost = GhostDrop(this)
        title = Gp.text(this, R.style.Ghost_Title)
        body = Gp.text(this, R.style.Ghost_Body).apply { textSize = 18f }
        unlock = Button(this, null, 0, R.style.Ghost_Button_Primary).apply {
            text = "Unlock"
            textSize = 16f
            setBackgroundResource(R.drawable.glass_primary)
            Glass.give(this)
            setOnClickListener { asking = false; askUnlock() } // who presses it sees no PIN pad, whatever became of the last one
        }
        val words = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(0, px(6), 0, px(6))
            addView(title, LinearLayout.LayoutParams(-1, -2))
            addView(body, LinearLayout.LayoutParams(-1, -2).apply { topMargin = px(10) })
        }
        val side = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            addView(ScrollView(context).apply { isVerticalScrollBarEnabled = false; isVerticalFadingEdgeEnabled = true; setFadingEdgeLength(px(20)); addView(words) }, LinearLayout.LayoutParams(-1, -2, 1f))
            addView(unlock, LinearLayout.LayoutParams(-1, px(52)).apply { topMargin = px(14) })
        }
        glides(ghost); glides(side)
        val sheet = GlassLayout(this).apply {
            glass.cut = Cut.PANEL
            glass.radius = px(36).toFloat()
            glass.lift = 24f
            orientation = if (low) LinearLayout.HORIZONTAL else LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            setPadding(px(24), px(24), px(24), px(24))
            minimumHeight = px(if (low) 220 else 356) // so that it stands still while the words come in
            addView(ghost, LinearLayout.LayoutParams(px(132), px(132)))
            addView(side, if (low) LinearLayout.LayoutParams(0, -2, 1f).apply { marginStart = px(12) } else LinearLayout.LayoutParams(-1, -2))
            visibility = View.GONE
        }
        val room = Room(this).apply {
            setPadding(px(24), px(32), px(24), px(32))
            clipChildren = false; clipToPadding = false // its shadow
            addView(sheet, FrameLayout.LayoutParams(if (resources.configuration.screenWidthDp > 560) px(if (low) 620 else 460) else -1, -2, Gravity.CENTER))
            setOnClickListener { finish() }
        }
        setContentView(room)
        Gp.edgeToEdge(this, room)
        Glass.swell(sheet, true, .5f, .5f)
        val s = WakeService.instance ?: return finish()
        s.onScene = show
        render(s.scene)
    }

    /** All of it is in the middle of the glass. With another line of words the rest moves on to make room for it. */
    private fun glides(v: View) = v.addOnLayoutChangeListener { _, _, top, _, _, _, was, _, end ->
        if (end == 0 || top == was || !Motion.on()) return@addOnLayoutChangeListener
        v.translationY += (was - top).toFloat()
        v.animate().translationY(0f).setDuration(420).setInterpolator(Glass.soft(this)).start()
    }

    /** The wall goes behind the bars and the camera, the glass on it keeps clear of them. */
    private class Room(c: Context) : FrameLayout(c) {
        private val wall = GlassBackdrop(c)
        init { addView(wall, LayoutParams(-1, -1)) }

        override fun onMeasure(w: Int, h: Int) {
            super.onMeasure(w, h)
            wall.measure(MeasureSpec.makeMeasureSpec(measuredWidth, MeasureSpec.EXACTLY), MeasureSpec.makeMeasureSpec(measuredHeight, MeasureSpec.EXACTLY))
        }

        override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
            super.onLayout(changed, l, t, r, b)
            wall.layout(0, 0, r - l, b - t)
        }
    }

    // While it is up, its ghost shows what goes on, and the words are here: no caption over it, and no second ghost.
    override fun onStart() { super.onStart(); Overlay.stage = feel }
    override fun onStop() { if (Overlay.stage === feel) Overlay.stage = null; super.onStop() }

    /** Now it has woken the phone. The light needn't wait for the broadcast that says so. */
    override fun onWindowFocusChanged(has: Boolean) { super.onWindowFocusChanged(has); Screen.look(this) }

    private fun render(s: WakeService.Scene) {
        val new = s.title != scene.title
        val opened = scene.unlock && s.over
        scene = s
        if (opened) return finish() // it is about the phone itself now
        title.text = s.title
        title.textSize = if (s.title.length > 60) 18f else 23f // the answer has your question above it
        body.text = s.text
        val long = s.text.length > 180
        for (t in listOf(title, body)) {
            t.gravity = if (long) Gravity.START else Gravity.CENTER
            // Lines of about the same length, but not while you speak: every word would move all of them.
            t.breakStrategy = if (!long && (s.over || s.unlock)) LineBreaker.BREAK_STRATEGY_BALANCED else LineBreaker.BREAK_STRATEGY_HIGH_QUALITY
        }
        body.visibility = if (s.text.isEmpty()) View.GONE else View.VISIBLE
        unlock.visibility = if (s.unlock) View.VISIBLE else View.GONE
        Overlay.stage?.let { if (it === feel) feel(Overlay.mood, 0f) }
        if (new) { Motion.enter(title); Motion.enter(body); if (s.over || s.unlock) ghost.hop() }
        if (s.unlock && Lock.on(this)) askUnlock()
        stay()
    }

    /** Long enough to read; the screen's own timeout still applies. */
    private fun stay() {
        ui.removeCallbacksAndMessages(null)
        if (scene.over) ui.postDelayed({ finish() }, 3000L + 60L * scene.text.length.coerceAtMost(300))
    }

    /** A tap closes it wherever it lands, on the words and on the glass too, but not on "Unlock". */
    private val taps by lazy {
        GestureDetector(this, object : GestureDetector.SimpleOnGestureListener() {
            override fun onSingleTapUp(e: MotionEvent): Boolean {
                val r = Rect()
                if (!unlock.isShown || !unlock.getGlobalVisibleRect(r) || !r.contains(e.x.toInt(), e.y.toInt())) finish()
                return true
            }
        })
    }

    override fun dispatchTouchEvent(e: MotionEvent): Boolean {
        stay() // who touches it is still reading: a long answer can be scrolled
        taps.onTouchEvent(e)
        return super.dispatchTouchEvent(e)
    }

    private fun askUnlock() {
        if (asking) return
        asking = true
        getSystemService(KeyguardManager::class.java).requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() { asking = false; WakeService.instance?.unlocked(); finish() }
            override fun onDismissCancelled() { asking = false }
            /** Also what it says when there is nothing left to unlock. */
            override fun onDismissError() { if (Lock.on(this@WakeActivity)) asking = false else onDismissSucceeded() }
        })
    }

    /** Closed by hand while it asks for the unlock, with Back or a tap beside the button: that is a no. */
    override fun finish() {
        if (scene.unlock) WakeService.instance?.drop()
        super.finish()
    }

    override fun onDestroy() {
        ui.removeCallbacksAndMessages(null)
        WakeService.instance?.let { if (it.onScene === show) it.onScene = null }
        super.onDestroy()
    }
}
