package com.ghostprime.connector

import android.annotation.SuppressLint
import android.graphics.Rect
import android.os.SystemClock
import android.view.MotionEvent
import android.view.View
import android.view.ViewTreeObserver
import kotlin.math.abs

/**
 * What a "yes" does. A card that asks comes up by itself: over the keyboard you are typing on, or in the place of the card before it, and Android
 * gives its button touches even while nothing of it can be seen. So a yes counts only when the button has been there for [ms], in full, at one
 * place and in the light. A tap before that does nothing; it doesn't look or sound switched off, because whoever reads the question first never
 * comes too early. A "no" needs no such rule.
 */
internal fun View.onYes(ms: Long = 800, yes: () -> Unit) { Yes(this, ms, yes) }

@SuppressLint("ClickableViewAccessibility") // a touch that counts goes on to the button, which makes a click of it
private class Yes(private val v: View, private val ms: Long, yes: () -> Unit) :
    View.OnAttachStateChangeListener, ViewTreeObserver.OnPreDrawListener, ViewTreeObserver.OnWindowFocusChangeListener {
    private var since = NEVER
    private val place = IntArray(2)
    private val was = IntArray(2) // where it has been since then
    private val seen = Rect()
    private val slop = Gp.px(v.context, 8)
    private var early = false
    private var lit = true
    private val screen: (Boolean) -> Unit = { lit = it; anew() }

    init {
        v.setOnTouchListener { _, e ->
            if (e.actionMasked == MotionEvent.ACTION_DOWN) early = !counts(e.eventTime) // when the finger came down, however late a slow phone gets to it
            early // and with it the rest of that touch, even if it is held until a new one would count
        }
        v.setOnClickListener { if (counts(SystemClock.uptimeMillis())) yes() } // a screen reader and a keyboard click without touching
        v.addOnAttachStateChangeListener(this)
        if (v.isAttachedToWindow) onViewAttachedToWindow(v)
    }

    private fun counts(t: Long): Boolean { look(); return t - since >= ms }
    private fun anew() { since = NEVER; look() }

    /** Before every frame, so [since] is the first one that shows all of it where it is now. */
    private fun look() {
        val there = lit && v.isShown && v.windowVisibility == View.VISIBLE && v.getLocalVisibleRect(seen) && seen.contains(v.width / 2, v.height / 2) &&
            generateSequence(v) { it.parent as? View }.all { it.alpha > .99f }
        if (!there) { since = NEVER; return }
        v.getLocationOnScreen(place)
        if (since != NEVER && abs(place[0] - was[0]) <= slop && abs(place[1] - was[1]) <= slop) return
        since = SystemClock.uptimeMillis()
        place.copyInto(was)
    }

    override fun onPreDraw(): Boolean { look(); return true }
    /** Something else was in front of it. */
    override fun onWindowFocusChanged(has: Boolean) { if (has) anew() }

    override fun onViewAttachedToWindow(x: View) {
        v.viewTreeObserver.addOnPreDrawListener(this)
        v.viewTreeObserver.addOnWindowFocusChangeListener(this)
        Screen.watch(v.context, screen)
    }

    override fun onViewDetachedFromWindow(x: View) {
        v.viewTreeObserver.removeOnPreDrawListener(this)
        v.viewTreeObserver.removeOnWindowFocusChangeListener(this)
        Screen.forget(v.context, screen)
        since = NEVER
    }

    private companion object { const val NEVER = Long.MAX_VALUE }
}
