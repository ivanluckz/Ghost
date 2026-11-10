package dev.blaise.leonis.mochi.care

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.provider.Settings
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.view.animation.PathInterpolator
import android.widget.TextView
import dev.blaise.leonis.R
import dev.blaise.leonis.mochi.sheet.MochiSheetActivity

/** What tapping Mochi's line does. */
enum class BubbleAction { NONE, NOTES, STORAGE }

/** The intent behind a bubble or notification tap; null for NONE. */
fun BubbleAction.intent(context: Context): Intent? = when (this) {
    BubbleAction.NONE -> null
    BubbleAction.NOTES -> MochiSheetActivity.intent(context, MochiSheetActivity.PROMPT_NOTES)
    BubbleAction.STORAGE -> Intent(Settings.ACTION_INTERNAL_STORAGE_SETTINGS)
}?.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)

/**
 * Mochi's speech bubble: one short line beside the buddy, gone after [SHOW_MS] or on a tap. It is a
 * second small overlay window, never focusable, so it never takes the keyboard from the app below.
 */
class Bubble(private val context: Context, private val wm: WindowManager) {
    private var view: TextView? = null
    private val hide = Runnable { dismiss() }
    var onGone: (() -> Unit)? = null

    val showing: Boolean get() = view != null

    /** Shows [line] beside a buddy at [bx],[by] of size [bs] (px) on a [sw]×[sh] screen. */
    fun show(line: String, bx: Int, by: Int, bs: Int, sw: Int, sh: Int, onTap: () -> Unit) {
        dismiss()
        val dp = context.resources.displayMetrics.density
        val tv = TextView(context).apply {
            text = line
            setTextColor(0xFFFBF3EA.toInt())
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
            maxLines = 3; ellipsize = TextUtils.TruncateAt.END
            maxWidth = (sw * 0.62f).toInt().coerceAtMost((280 * dp).toInt())
            setPadding((14 * dp).toInt(), (9 * dp).toInt(), (14 * dp).toInt(), (10 * dp).toInt())
            background = GradientDrawable().apply {
                cornerRadius = 18 * dp
                setColor(0xF22E2E5C.toInt())
                setStroke((1 * dp).toInt().coerceAtLeast(1), 0x66FFB547)
            }
            elevation = 6 * dp
            contentDescription = "Mochi says: $line"
            setOnClickListener { dismiss(); onTap() }
        }
        tv.measure(View.MeasureSpec.makeMeasureSpec(sw, View.MeasureSpec.AT_MOST), View.MeasureSpec.makeMeasureSpec(sh, View.MeasureSpec.AT_MOST))
        val w = tv.measuredWidth; val h = tv.measuredHeight
        val gap = (6 * dp).toInt()
        val onRight = bx + bs / 2 > sw / 2
        val x = (if (onRight) bx - w - gap else bx + bs + gap).coerceIn(gap, (sw - w - gap).coerceAtLeast(gap))
        val y = (by + bs / 2 - h / 2).coerceIn(gap, (sh - h - gap).coerceAtLeast(gap))
        val lp = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.START; this.x = x; this.y = y }
        if (runCatching { wm.addView(tv, lp) }.isFailure) return
        view = tv
        // A small pop from the buddy's side; the system's animator scale (and "Remove animations") applies.
        tv.pivotX = if (onRight) w.toFloat() else 0f; tv.pivotY = h / 2f
        tv.alpha = 0f; tv.scaleX = 0.86f; tv.scaleY = 0.86f
        tv.animate().alpha(1f).scaleX(1f).scaleY(1f).setDuration(220).setInterpolator(PathInterpolator(0.2f, 0.9f, 0.3f, 1.1f)).start()
        tv.postDelayed(hide, SHOW_MS)
    }

    fun dismiss() {
        val v = view ?: return
        view = null
        v.removeCallbacks(hide)
        runCatching { wm.removeViewImmediate(v) }
        onGone?.invoke()
    }

    companion object {
        const val SHOW_MS = 8_000L
        private const val CHANNEL = "mochi_says"
        private const val NOTE_ID = 72

        /** When the buddy can't speak (hidden, parked, the app in front), the line goes to a quiet notification. */
        fun notify(context: Context, line: String, action: BubbleAction) {
            val nm = context.getSystemService(NotificationManager::class.java)
            nm.createNotificationChannel(NotificationChannel(CHANNEL, "Mochi says", NotificationManager.IMPORTANCE_LOW).apply {
                description = "Mochi's nudges: battery, storage, bedtime, screen time, the morning check-in"
            })
            val tap = action.intent(context)?.let { PendingIntent.getActivity(context, 73, it, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT) }
            val n = Notification.Builder(context, CHANNEL)
                .setSmallIcon(R.drawable.ic_mochi_notif)
                .setContentTitle("Mochi")
                .setContentText(line)
                .setStyle(Notification.BigTextStyle().bigText(line))
                .setAutoCancel(true)
                .apply { if (tap != null) setContentIntent(tap) }
                .build()
            runCatching { nm.notify(NOTE_ID, n) }
        }
    }
}
