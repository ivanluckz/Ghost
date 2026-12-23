package com.ghostprime.connector

import android.app.KeyguardManager
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.View
import android.widget.Button
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat

// What "Hey Ghost" shows over the lock screen: listening, the answer, or the request to unlock.
// Only this small screen shows there, never the app itself (chats, keys, laptop control). All the
// work is WakeService's; this closes itself once there is nothing left to say.
class WakeActivity : AppCompatActivity() {
    private val ui = Handler(Looper.getMainLooper())
    private lateinit var title: TextView
    private lateinit var body: TextView
    private lateinit var unlock: Button
    private var asking = false
    private val show: (WakeService.Scene) -> Unit = { render(it) }

    override fun onCreate(b: Bundle?) {
        super.onCreate(b)
        setShowWhenLocked(true)
        setTurnScreenOn(true)
        title = Gp.text(this, R.style.Ghost_Title, "").apply { gravity = Gravity.CENTER; textSize = 22f }
        body = Gp.text(this, R.style.Ghost_Body, "").apply { gravity = Gravity.CENTER; textSize = 18f; maxLines = 12 }
        unlock = Button(this, null, 0, R.style.Ghost_Button_Primary).apply { text = "Unlock"; setOnClickListener { askUnlock() } }
        setContentView(LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER
            background = ContextCompat.getDrawable(context, R.drawable.bg_window)
            val p = Gp.px(context, 32)
            setPadding(p, p, p, p)
            addView(ImageView(context).apply { setImageResource(R.drawable.ic_ghost) }, LinearLayout.LayoutParams(Gp.px(context, 72), Gp.px(context, 72)))
            addView(title, LinearLayout.LayoutParams(-1, -2).apply { topMargin = Gp.px(context, 24) })
            addView(body, LinearLayout.LayoutParams(-1, -2).apply { topMargin = Gp.px(context, 12) })
            addView(unlock, LinearLayout.LayoutParams(-2, -2).apply { topMargin = Gp.px(context, 24) })
            setOnClickListener { finish() }
            Gp.edgeToEdge(this@WakeActivity, this)
        })
        val s = WakeService.instance ?: return finish()
        s.onScene = show
        render(s.scene)
    }

    private fun render(s: WakeService.Scene) {
        ui.removeCallbacksAndMessages(null)
        title.text = s.title
        body.text = s.text
        unlock.visibility = if (s.unlock) View.VISIBLE else View.GONE
        if (s.unlock) askUnlock()
        // Long enough to read; the screen's own timeout still applies.
        if (s.over) ui.postDelayed({ finish() }, 3000L + 60L * s.text.length.coerceAtMost(300))
    }

    private fun askUnlock() {
        if (asking) return
        asking = true
        getSystemService(KeyguardManager::class.java).requestDismissKeyguard(this, object : KeyguardManager.KeyguardDismissCallback() {
            override fun onDismissSucceeded() { asking = false; WakeService.instance?.unlocked(); finish() }
            override fun onDismissCancelled() { asking = false }
            override fun onDismissError() { asking = false }
        })
    }

    override fun onDestroy() {
        ui.removeCallbacksAndMessages(null)
        WakeService.instance?.let { if (it.onScene === show) it.onScene = null }
        super.onDestroy()
    }
}
