package dev.blaise.leonis.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import dev.blaise.leonis.ghost.GhostFrame
import dev.blaise.leonis.ghost.GhostBuddyPainter
import dev.blaise.leonis.ghost.SkyState
import dev.blaise.leonis.ghost.reducedMotion
import dev.blaise.ghost.Mood
import dev.blaise.ghost.MoodAnimator
import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.sin

/**
 * When the opening plays: on a fresh open from the home-screen icon, at most once every
 * [GAP_MS] (Ghost's service keeps the app alive, so "once per process" meant almost never), plus
 * on request from the Phone tab. Rotating or coming back from another app never replays it.
 */
object IntroOnce {
    private const val GAP_MS = 20 * 60_000L
    @Volatile var played = false
    @Volatile var forced = false
    fun due(context: android.content.Context, fromLauncher: Boolean): Boolean {
        if (forced) return true
        if (!fromLauncher) return !played && last(context) == 0L
        return System.currentTimeMillis() - last(context) > GAP_MS
    }
    fun mark(context: android.content.Context) {
        played = true; forced = false
        context.getSharedPreferences("ghost", android.content.Context.MODE_PRIVATE).edit().putLong("intro_at", System.currentTimeMillis()).apply()
    }
    private fun last(context: android.content.Context) = context.getSharedPreferences("ghost", android.content.Context.MODE_PRIVATE).getLong("intro_at", 0L)
}

/**
 * Ghost's opening (Plan 5, ~2 s, tap to skip): a shooting star streaks across the dusk sky and
 * bursts into motes that swirl in and gather into Ghost, who pops into being with a squash and a
 * blink; "Ghost" writes itself in the serif; then the whole sky lifts away into the app. Reduced
 * motion: a short fade only.
 */
@Composable
fun Intro(onDone: () -> Unit) {
    val context = LocalContext.current
    val look = remember { SkyState.look(context) }
    val reduced = remember { reducedMotion() }
    val t = remember { Animatable(0f) }
    val pose = remember { MoodAnimator().also { it.set(Mood.DONE, -10.0) } }
    LaunchedEffect(Unit) {
        IntroOnce.mark(context)   // set at the start: a rotation mid-intro doesn't replay it
        if (reduced) { t.snapTo(END - 0.3f); t.animateTo(END, tween(300)) }
        else t.animateTo(END, tween((END * 1000).toInt(), easing = LinearEasing))
        onDone()
    }
    // The clock is read only inside draw and layer blocks: the intro redraws each frame without recomposing.
    fun outAt(time: Float) = ((time - (END - 0.35f)) / 0.35f).coerceIn(0f, 1f)
    val sky = remember { Brush.verticalGradient(listOf(Color(0xFF15122A), Color(0xFF1D1934), Color(0xFF2A1F3A))) }
    val tailColors = remember { listOf(Color.Transparent, Color(0xCCFFF2CC)) }

    Box(
        Modifier.fillMaxSize()
            .graphicsLayer { val out = outAt(t.value); alpha = 1f - out; scaleX = 1f + out * 0.06f; scaleY = scaleX; translationY = -out * 40.dp.toPx() }
            .pointerInput(Unit) { detectTapGestures { IntroOnce.mark(context); onDone() } }
            .semantics { contentDescription = "Ghost opening. Tap to skip." },
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val time = t.value
            val w = size.width; val h = size.height
            val cx = w / 2f; val cy = h * 0.42f
            drawRect(sky)
            drawRect(Brush.radialGradient(listOf(Color(0x40FF9A2E), Color.Transparent), center = Offset(cx, h * 0.95f), radius = w))
            // Fixed stars, twinkling a little.
            for (i in 0 until 22) {
                val sx = ((i * 0.6180339f) % 1f) * w; val sy = ((i * 0.3819660f * 1.7f) % 1f) * h * 0.8f
                val a = 0.25f + 0.35f * (0.5f + 0.5f * sin(time * 5f + i))
                drawCircle(Color.White.copy(alpha = a), radius = 1.4.dp.toPx(), center = Offset(sx, sy))
            }
            // 1. The shooting star: 0 → 0.45 s, top-left to Ghost's place, with a fading tail.
            val s = (time / 0.45f).coerceIn(0f, 1f)
            if (time < 0.55f) {
                val e = 1f - (1f - s) * (1f - s)
                val head = Offset(lerp(-0.1f * w, cx, e), lerp(h * 0.08f, cy, e))
                val tail = Offset(head.x - w * 0.32f * (1f - s * 0.6f), head.y - h * 0.12f * (1f - s * 0.6f))
                drawLine(Brush.linearGradient(tailColors, tail, head), tail, head, strokeWidth = 3.dp.toPx(), cap = StrokeCap.Round)
                drawCircle(Brush.radialGradient(listOf(Color(0xFFFFF4D6), Color(0x00FFB547)), center = head, radius = 18.dp.toPx()), radius = 18.dp.toPx(), center = head)
            }
            // 2. The burst: 0.45 → 1.15 s, motes fly out, then spiral in to Ghost's outline.
            if (time in 0.45f..1.25f) {
                val k = ((time - 0.45f) / 0.7f).coerceIn(0f, 1f)
                val outward = sin(k * PI.toFloat())          // out, then back in
                val inward = k * k
                for (i in 0 until 14) {
                    val base = i * (2f * PI.toFloat() / 14f)
                    val angle = base + k * 3.2f
                    val r = w * (0.08f + 0.34f * outward) * (1f - inward * 0.55f)
                    val p = Offset(cx + cos(angle) * r, cy + sin(angle) * r * 0.72f)
                    val rad = (4f + 6f * (1f - k)).dp.toPx()
                    val a = 0.9f - 0.5f * k
                    // A soft mote from two plain circles (no shader per mote per frame).
                    drawCircle(Color(0xFFFFB547), radius = rad * 2.2f, center = p, alpha = a * 0.22f)
                    drawCircle(Color(0xFFFFF4D6), radius = rad, center = p, alpha = a)
                }
            }
            // 3. Ghost gathers: from 0.95 s, inflating with an overshoot and settling (a squash-pop).
            val g = ((time - 0.85f) / 0.45f).coerceIn(0f, 1f)
            if (g > 0f) {
                val pop = 1f + 0.18f * sin(g * PI.toFloat() * 1.6f) * exp(-3f * g)
                val side = w * 0.58f * (0.55f + 0.45f * easeOut(g)) * pop
                val pz = pose.pose(((time - 0.85f).coerceAtLeast(0f) + 0.9).toDouble()).let { p ->
                    // Eyes closed while forming, then a blink open as it lands.
                    if (g < 0.7f) p.copy(eyeOpen = 0.12f, burst = -1f) else p.copy(burst = -1f)
                }
                drawIntoCanvas { c ->
                    val n = c.nativeCanvas
                    n.save(); n.translate(cx - side / 2f, cy - side / 2f)
                    val alpha = (g * 2.2f).coerceIn(0f, 1f)
                    n.saveLayerAlpha(0f, 0f, side, side, (alpha * 255).toInt())
                    GhostBuddyPainter.draw(n, GhostFrame(look, pz, sky = false, t = time), side)
                    n.restore(); n.restore()
                }
            }
        }
        // 4. The wordmark writes itself, letter by letter, from 1.2 s.
        Column(Modifier.align(Alignment.BottomCenter).padding(bottom = 150.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Row {
                WORD.forEachIndexed { i, ch ->
                    Text(
                        ch.toString(),
                        style = Type.display.copy(fontSize = 56.sp, letterSpacing = 0.01.em),
                        modifier = Modifier.graphicsLayer { val a = ((t.value - 1.05f - i * 0.05f) / 0.25f).coerceIn(0f, 1f); alpha = a; translationY = (1f - easeOut(a)) * 18.dp.toPx() },
                    )
                }
            }
            Text("with Ghost", style = Type.number.copy(fontSize = 20.sp, fontStyle = FontStyle.Italic), modifier = Modifier.offset(y = (-4).dp).graphicsLayer { alpha = ((t.value - 1.4f) / 0.3f).coerceIn(0f, 1f) })
        }
    }
}

private const val END = 2.0f
private const val WORD = "Ghost"
private fun lerp(a: Float, b: Float, t: Float) = a + (b - a) * t
private fun easeOut(t: Float) = 1f - (1f - t) * (1f - t) * (1f - t)
