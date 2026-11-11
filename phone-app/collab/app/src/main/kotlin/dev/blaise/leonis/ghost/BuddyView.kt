package dev.blaise.leonis.ghost

import android.animation.ValueAnimator
import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.view.Choreographer
import android.view.GestureDetector
import android.view.MotionEvent
import android.view.VelocityTracker
import android.view.View
import android.view.animation.DecelerateInterpolator
import dev.blaise.ghost.BuddyPhysics
import dev.blaise.ghost.GhostLook
import dev.blaise.ghost.Mood
import dev.blaise.ghost.motion.Life
import kotlin.math.abs
import dev.blaise.ghost.Pt

/**
 * The floating Ghost. Draws itself with GhostBuddyPainter (a gentle 8 fps breath at rest, 60 fps while a
 * mood, a press or a hop moves it), squishes under the finger and looks at it, hops on a tap, moves
 * with the finger, snaps to the nearer edge, and parks mostly off-screen when asked. The host
 * (GhostService) owns the window and moves it.
 */
class BuddyView(context: Context, private val host: Host) : View(context) {
    interface Host {
        /** Screen width and height in px. */
        fun screen(): Pt
        /** The buddy's size in px (the window's width), valid before the first layout. */
        fun size(): Float
        /** Moves the window so the view's top-left is at (x, y). */
        fun move(x: Float, y: Float)
        fun position(): Pt
        fun onTap()
        fun onLongPress(anchor: View)
        fun onPositionSettled(fx: Float, fy: Float)
    }

    var look: GhostLook? = null
        set(v) { field = v; invalidate() }
    private val life = Life(reducedMotion())
    private val ghost = dev.blaise.ghost.ghost.GhostAnim()
    private val sizePx get() = host.size().takeIf { it > 0f } ?: width.toFloat()
    private val slopPx = 5f * resources.displayMetrics.density

    private var running = false
    private var parked = false
    private var lastFrameNs = 0L
    private val frameCallback = object : Choreographer.FrameCallback {
        override fun doFrame(frameTimeNanos: Long) {
            if (!running) return
            // 60 fps while anything moves (a mood, a press, a hop), a gentle 8 fps breath otherwise.
            val fps = if (life.busy(frameTimeNanos / 1e9)) 60 else IDLE_FPS
            lastFrameNs = frameTimeNanos
            invalidate()
            // Every vsync while busy; at rest, wake only when the next breath frame is due.
            if (fps >= 60) Choreographer.getInstance().postFrameCallback(this)
            else Choreographer.getInstance().postFrameCallbackDelayed(this, 1000L / fps)
        }
    }

    private var dragging = false
    private var downX = 0f
    private var downY = 0f
    private var downNs = 0L
    private var startX = 0f
    private var startY = 0f
    private var velocity: VelocityTracker? = null
    private var settle: ValueAnimator? = null
    private val gestures = GestureDetector(context, object : GestureDetector.SimpleOnGestureListener() {
        override fun onSingleTapUp(e: MotionEvent): Boolean { if (!dragging) { life.tap(System.nanoTime() / 1e9); kick(); host.onTap() }; return true }
        override fun onLongPress(e: MotionEvent) { if (!dragging) host.onLongPress(this@BuddyView) }
    })

    fun setMood(mood: Mood) { val t = System.nanoTime() / 1e9; life.mood(mood, t); ghost.set(mood, t); kick() }

    /** Back to full rate at once (a press or a mood shouldn't wait for the idle frame). */
    private fun kick() { if (running) { Choreographer.getInstance().removeFrameCallback(frameCallback); Choreographer.getInstance().postFrameCallback(frameCallback) }; invalidate() }

    /** Slides 70 % off its edge and stops drawing; un-parking restores the saved position. */
    fun park(on: Boolean) {
        if (parked == on) return
        parked = on
        val s = host.screen()
        val pos = host.position()
        if (on) {
            val leftSide = pos.x + sizePx / 2 < s.x / 2
            glide(pos, Pt(if (leftSide) -sizePx * 0.7f else s.x - sizePx * 0.3f, pos.y), remember = false)
            stop()
        } else {
            glide(pos, BuddyPhysics.snap(pos.x, pos.y, s.x, s.y, sizePx), remember = true)
            start()
        }
    }

    fun start() { if (!running && !parked) { life.reducedMotion = reducedMotion(); running = true; lastFrameNs = 0L; Choreographer.getInstance().postFrameCallback(frameCallback) } }
    fun stop() { running = false; Choreographer.getInstance().removeFrameCallback(frameCallback) }

    override fun onAttachedToWindow() { super.onAttachedToWindow(); start() }
    override fun onDetachedFromWindow() { stop(); settle?.cancel(); super.onDetachedFromWindow() }

    override fun onDraw(canvas: Canvas) {
        val l = look ?: return
        val t = System.nanoTime() / 1e9
        val o = life.frame(t)
        if (IdentityState.current == Identity.GHOST) {
            GhostPainter.draw(canvas, ghost.pose(if (life.reducedMotion) 0.0 else t), night = l.band == dev.blaise.ghost.TimeBand.NIGHT, size = sizePx)
        } else {
            GhostBuddyPainter.draw(canvas, GhostFrame(l, o.pose, sky = false, t = if (life.reducedMotion) 0f else t.toFloat()), sizePx)
        }
    }

    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(e: MotionEvent): Boolean {
        gestures.onTouchEvent(e)
        when (e.actionMasked) {
            MotionEvent.ACTION_DOWN -> {
                settle?.cancel()
                dragging = false
                downX = e.rawX; downY = e.rawY; downNs = System.nanoTime()
                host.position().let { startX = it.x; startY = it.y }
                velocity = VelocityTracker.obtain().also { it.addMovement(e) }
                // Squish under the finger and look at it.
                life.touchDown((e.x / sizePx - 0.5f) * 2f, (e.y / sizePx - 0.5f) * 2f, System.nanoTime() / 1e9)
                kick()
            }
            MotionEvent.ACTION_MOVE -> {
                velocity?.addMovement(e)
                val dx = e.rawX - downX; val dy = e.rawY - downY
                // A rub (back and forth on the spot) is a pet, not a drag: decide only once the finger has
                // clearly travelled (half Ghost's size), or moved past the slop without turning back.
                val far = abs(dx) + abs(dy) > sizePx * 0.5f
                val held = System.nanoTime() - downNs > 220_000_000L
                if (!dragging && BuddyPhysics.isDrag(dx, dy, slopPx) && (far || (held && !life.rubbing))) dragging = true
                if (dragging) host.move(startX + dx, startY + dy)
                // While dragged, Ghost looks the way it is being pulled.
                else if (life.touchMove((e.x / sizePx - 0.5f) * 2f, (e.y / sizePx - 0.5f) * 2f, System.nanoTime() / 1e9)) {
                    performHapticFeedback(android.view.HapticFeedbackConstants.CONFIRM); kick()
                }
                if (dragging) life.look((dx / sizePx).coerceIn(-1f, 1f), (dy / sizePx).coerceIn(-1f, 1f))
            }
            MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> {
                life.touchUp()
                val v = velocity; velocity = null
                if (dragging) {
                    val s = host.screen()
                    val pos = host.position()
                    val target = if (v != null) { v.computeCurrentVelocity(1000); BuddyPhysics.flickTarget(pos.x, pos.y, v.xVelocity, v.yVelocity, s.x, s.y, sizePx) } else BuddyPhysics.snap(pos.x, pos.y, s.x, s.y, sizePx)
                    glide(pos, target, remember = true)
                }
                v?.recycle()
                dragging = false
            }
        }
        return true
    }

    private fun glide(from: Pt, to: Pt, remember: Boolean) {
        settle?.cancel()
        settle = ValueAnimator.ofFloat(0f, 1f).apply {
            duration = 220
            interpolator = DecelerateInterpolator()
            addUpdateListener { a -> val k = a.animatedValue as Float; host.move(from.x + (to.x - from.x) * k, from.y + (to.y - from.y) * k) }
            if (remember) doOnEnd { val s = host.screen(); host.onPositionSettled(to.x / s.x, to.y / s.y) }
            start()
        }
    }

    private fun ValueAnimator.doOnEnd(block: () -> Unit) = addListener(object : android.animation.AnimatorListenerAdapter() {
        override fun onAnimationEnd(animation: android.animation.Animator) = block()
    })

    private companion object { const val IDLE_FPS = 8 }
}
