package dev.blaise.leonis.ghost

import android.animation.ValueAnimator
import android.content.Context
import android.hardware.Sensor
import android.hardware.SensorEvent
import android.hardware.SensorEventListener
import android.hardware.SensorManager
import android.view.HapticFeedbackConstants
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import dev.blaise.ghost.GhostLook
import dev.blaise.ghost.Mood
import dev.blaise.ghost.motion.Life
import dev.blaise.ghost.motion.Spring
import kotlinx.coroutines.delay
import kotlin.math.abs

/** "Remove animations" (or animator scale 0): Ghost still changes mood, without springs or effects. */
fun reducedMotion(): Boolean = !ValueAnimator.areAnimatorsEnabled()

private fun now(): Double = System.nanoTime() / 1e9

/**
 * Ghost alive in Compose (Plan 4): reacts to touch (press squish, tap hop, petting hearts, eyes on
 * the finger), to the phone's tilt (the light and the stars move), to talking and listening, and
 * plays its moods. Draws at 30 fps while resting and 60 while anything moves, only while resumed.
 */
@Composable
fun LiveGhost(
    look: GhostLook,
    mood: Mood,
    modifier: Modifier = Modifier,
    sky: Boolean = false,
    tilt: Boolean = true,
    stretchy: Boolean = false,
    /** Read every frame (not at composition), so a speaking or listening Ghost never recomposes its parent. */
    talk: () -> Float = { 0f },
    level: () -> Float = { 0f },
    lookAt: Offset? = null,
    description: String = "Ghost",
    onTap: (() -> Unit)? = null,
) {
    val context = LocalContext.current
    val view = LocalView.current
    val life = remember { Life(reducedMotion()) }
    val ghost = remember { dev.blaise.ghost.ghost.GhostAnim() }
    val dragX = remember { Spring(0.7f, 0.35f) }
    val dragY = remember { Spring(0.7f, 0.35f) }
    var tick by remember { mutableLongStateOf(0L) }
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val resumed = lifecycle.isAtLeast(Lifecycle.State.RESUMED)

    LaunchedEffect(mood) { life.mood(mood, now()) }
    LaunchedEffect(lookAt) { life.look(lookAt?.x, lookAt?.y) }
    LaunchedEffect(resumed) {
        if (!resumed) return@LaunchedEffect
        life.reducedMotion = reducedMotion()
        var last = now()
        while (true) {
            withFrameNanos { }
            val t = now()
            val dt = (t - last).toFloat(); last = t
            dragX.step(dt); dragY.step(dt)
            life.talking(talk()); life.hearing(level())
            tick++
            val idle = if (life.reducedMotion) REDUCED_FPS else IDLE_FPS
            delay(if (life.busy(t) || !dragX.settled || !dragY.settled) 1L else 1000L / idle)
        }
    }
    if (tilt && resumed && !life.reducedMotion) TiltEffect(context) { x, y -> life.tilt(x, y) }

    Box(
        modifier
            .semantics { contentDescription = description }
            // Read the frame tick here so the layer moves each frame (the springs are not Compose state).
            .graphicsLayer { if (tick >= 0) { translationX = dragX.value; translationY = dragY.value } }
            .pointerInput(onTap, stretchy) {
                awaitEachGesture {
                    val down = awaitFirstDown()
                    val half = size.width.coerceAtLeast(1) / 2f
                    fun rel(o: Offset) = ((o.x - half) / half) to ((o.y - size.height / 2f) / half)
                    val t0 = now()
                    rel(down.position).let { (x, y) -> life.touchDown(x, y, t0) }
                    var moved = 0f
                    var total = Offset.Zero
                    try { while (true) {
                        val ev = awaitPointerEvent()
                        val c = ev.changes.firstOrNull { it.id == down.id } ?: break
                        if (!c.pressed) break
                        val d = c.positionChange()
                        moved += abs(d.x) + abs(d.y)
                        total += d
                        val (x, y) = rel(c.position)
                        if (life.touchMove(x, y, now())) view.performHapticFeedback(HapticFeedbackConstants.CONFIRM)
                        if (stretchy && !life.reducedMotion) {
                            // A little give, then resistance (rubber band), and back with a spring on release.
                            dragX.snap(rubber(total.x, size.width.toFloat())); dragY.snap(rubber(total.y, size.height.toFloat()))
                        }
                        // Only the stretchy hero keeps the drag; elsewhere a drag still scrolls or pulls the sheet.
                        if (stretchy) c.consume()
                    } } finally {
                        // Also when the gesture is cancelled: Ghost never stays squished.
                        life.touchUp()
                        dragX.target = 0f; dragY.target = 0f
                    }
                    if (moved < 24f && now() - t0 < 0.4) {
                        life.tap(now())
                        view.performHapticFeedback(HapticFeedbackConstants.CONTEXT_CLICK)
                        onTap?.invoke()
                    }
                }
            },
    ) {
        // The tick is read in the draw phase only, so a frame redraws without recomposing anything.
        Canvas(Modifier.fillMaxSize()) {
            if (tick < 0) return@Canvas
            val t = now()
            val o = life.frame(t)
            val clock = if (life.reducedMotion) 0f else t.toFloat()   // reduced motion: the friend and ring rest
            val side = size.minDimension
            drawIntoCanvas { c ->
                val n = c.nativeCanvas
                n.save(); n.translate((size.width - side) / 2f, (size.height - side) / 2f)
                if (IdentityState.current == Identity.GHOST) {
                    ghost.set(mood, t)
                    GhostPainter.draw(n, ghost.pose(if (life.reducedMotion) 0.0 else t), night = look.band == dev.blaise.ghost.TimeBand.NIGHT, size = side)
                } else {
                    GhostBuddyPainter.draw(n, GhostFrame(look, o.pose, sky = sky, t = clock, lightX = o.lightX, lightY = o.lightY), side)
                }
                n.restore()
            }
        }
    }
}

private const val IDLE_FPS = 30
private const val REDUCED_FPS = 8

private const val DEAD_BAND = 0.03f

private fun rubber(d: Float, dim: Float, c: Float = 0.55f): Float = (d * dim * c) / (dim + c * abs(d)) * 0.35f

/** The phone's tilt from gravity, low rate, only while composed. */
@Composable
private fun TiltEffect(context: Context, onTilt: (Float, Float) -> Unit) {
    DisposableEffect(Unit) {
        val sm = context.getSystemService(SensorManager::class.java)
        val sensor = sm?.getDefaultSensor(Sensor.TYPE_GRAVITY) ?: sm?.getDefaultSensor(Sensor.TYPE_ACCELEROMETER)
        val l = object : SensorEventListener {
            private var gx = 0f; private var gy = 9.81f
            private var sentX = 9f; private var sentY = 9f
            override fun onSensorChanged(e: SensorEvent) {
                gx += (e.values[0] - gx) * 0.15f; gy += (e.values[1] - gy) * 0.15f
                // Upright in the hand is gy ≈ 7; leaning back or forward moves the light up or down.
                val x = (-gx / 9.81f * 1.6f).coerceIn(-1f, 1f)
                val y = ((gy / 9.81f - 0.72f) * 2.2f).coerceIn(-1f, 1f)
                // A dead band: hand tremor must not keep Ghost at full frame rate.
                if (abs(x - sentX) < DEAD_BAND && abs(y - sentY) < DEAD_BAND) return
                sentX = x; sentY = y
                onTilt(x, y)
            }
            override fun onAccuracyChanged(s: Sensor?, a: Int) {}
        }
        if (sensor != null) sm.registerListener(l, sensor, SensorManager.SENSOR_DELAY_UI)
        onDispose { sm?.unregisterListener(l) }
    }
}
