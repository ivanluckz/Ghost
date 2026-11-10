package dev.blaise.leonis.ui

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.Font
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import dev.blaise.leonis.R
import dev.blaise.leonis.mochi.SkyState
import dev.blaise.leonis.mochi.reducedMotion

/** Instrument Serif (OFL, assets/licences) for display; the system sans for everything you read. */
val Serif = FontFamily(Font(R.font.instrument_serif), Font(R.font.instrument_serif_italic, style = FontStyle.Italic))

/** Size-specific tracking (apple-design §15): large serif tight, small labels open. */
object Type {
    val display get() = TextStyle(fontFamily = Serif, fontSize = 44.sp, lineHeight = 46.sp, letterSpacing = (-0.02).em, color = Observatory.Star)
    val title get() = TextStyle(fontFamily = Serif, fontSize = 30.sp, lineHeight = 34.sp, letterSpacing = (-0.01).em, color = Observatory.Star)
    val number get() = TextStyle(fontFamily = Serif, fontStyle = FontStyle.Italic, fontSize = 18.sp, color = Observatory.Gold)
    val label get() = TextStyle(fontSize = 11.sp, letterSpacing = 0.12.em, fontWeight = FontWeight.SemiBold, color = Observatory.Star.copy(alpha = 0.78f))
}

/**
 * The ground every screen sits on: Mochi's sky for this season and hour, deepening to night at the
 * bottom, with a soft glow and a few fixed stars. Drawn once per size (no animation, no sensor).
 */
@Composable
fun SkyGround(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    val context = LocalContext.current
    val look = remember { SkyState.look(context) }
    val top = Color(0xFF000000.toInt() or look.skyTop)
    val glow = Color(0xFF000000.toInt() or look.glow)
    val ghost = dev.blaise.leonis.mochi.IdentityState.current == dev.blaise.leonis.mochi.Identity.GHOST
    Box(
        modifier.fillMaxSize().drawBehind {
            // The sky tints the top rather than filling it: cream headings stay readable on bright day skies.
            drawRect(Brush.verticalGradient(0f to Observatory.Night, 1f to Observatory.Deep))
            if (ghost) {
                // Ghost-Prime's aurora (the boards' gp-aurora): three soft crimson blooms, no stars.
                val a = if (Observatory.skin.light) 0.22f else 0.38f
                drawRect(Brush.radialGradient(listOf(Color(0xFFE0102F).copy(alpha = a), Color.Transparent), center = Offset(size.width * 0.12f, size.height * 0.04f), radius = size.width * 0.95f))
                drawRect(Brush.radialGradient(listOf(Color(0xFFFF4D2E).copy(alpha = a * 0.55f), Color.Transparent), center = Offset(size.width * 1.0f, size.height * 0.30f), radius = size.width * 0.8f))
                drawRect(Brush.radialGradient(listOf(Color(0xFFC0001A).copy(alpha = a * 0.5f), Color.Transparent), center = Offset(size.width * 0.3f, size.height * 1.0f), radius = size.width * 0.9f))
            } else {
                drawRect(Brush.verticalGradient(0f to top.copy(alpha = 0.34f), 0.5f to Color.Transparent))
                drawRect(Brush.radialGradient(listOf(glow.copy(alpha = 0.16f), Color.Transparent), center = Offset(size.width * 0.8f, size.height * 0.02f), radius = size.width * 0.9f))
                for (i in STARS.indices step 3) drawCircle(Color.White.copy(alpha = STARS[i + 2]), radius = 1.2.dp.toPx(), center = Offset(STARS[i] * size.width, STARS[i + 1] * size.height * 0.5f))
            }
        },
    ) {
        // Without a Surface, text would default to black: everything on the sky reads in starlight.
        androidx.compose.runtime.CompositionLocalProvider(androidx.compose.material3.LocalContentColor provides Observatory.Star) { content() }
    }
}

private val STARS = floatArrayOf(0.08f, 0.10f, 0.5f, 0.22f, 0.04f, 0.35f, 0.41f, 0.16f, 0.6f, 0.63f, 0.07f, 0.4f, 0.77f, 0.21f, 0.55f, 0.92f, 0.12f, 0.3f, 0.15f, 0.33f, 0.35f, 0.33f, 0.40f, 0.25f, 0.58f, 0.30f, 0.45f, 0.86f, 0.38f, 0.3f, 0.70f, 0.46f, 0.2f)

/** A dip on touch-down that springs back (apple-design §1: feedback on the press, not the release). */
fun Modifier.pressDip(interaction: MutableInteractionSource): Modifier = composed {
    val pressed by interaction.collectIsPressedAsState()
    val reduced = remember { reducedMotion() }
    val k by animateFloatAsState(if (pressed && !reduced) 0.97f else 1f, spring(dampingRatio = 0.7f, stiffness = Spring.StiffnessMedium), label = "dip")
    graphicsLayer { scaleX = k; scaleY = k }
}

/** The glass material as a modifier, for screens that build their own column. */
fun Modifier.glass(padding: Dp = 18.dp): Modifier = this.fillMaxWidth()
    .clip(RoundedCornerShape(26.dp))
    .background(Brush.verticalGradient(listOf(Observatory.PanelHigh.copy(alpha = 0.62f), Observatory.Panel.copy(alpha = 0.46f))))
    .border(1.dp, Observatory.Star.copy(alpha = 0.09f), RoundedCornerShape(26.dp))
    .padding(padding)

/** A numbered section label: "01" in italic serif gold, the title in serif. */
@Composable
fun SectionLabel(number: String, title: String, modifier: Modifier = Modifier) {
    Row(modifier, verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        Text(number, style = Type.number, modifier = Modifier.padding(bottom = 4.dp))
        Text(title, style = Type.title)
    }
}

/**
 * Glass: a translucent card with a bright top edge (light catching the material) and a hairline,
 * heavier for structure (apple-design §12). Content is crisp on top of it.
 */
@Composable
fun GlassCard(modifier: Modifier = Modifier, number: String? = null, title: String? = null, content: @Composable ColumnScope.() -> Unit) {
    Column(
        modifier.fillMaxWidth()
            .clip(RoundedCornerShape(26.dp))
            .background(Brush.verticalGradient(listOf(Observatory.PanelHigh.copy(alpha = 0.62f), Observatory.Panel.copy(alpha = 0.46f))))
            .border(1.dp, Observatory.Star.copy(alpha = 0.09f), RoundedCornerShape(26.dp))
            .drawBehind { drawLine(Brush.horizontalGradient(listOf(Color.Transparent, Color.White.copy(alpha = 0.22f), Color.Transparent)), Offset(24f, 1f), Offset(size.width - 24f, 1f), strokeWidth = 1.5f) }
            .padding(horizontal = 18.dp, vertical = 18.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (number != null && title != null) SectionLabel(number, title)
        content()
    }
}

enum class TabIcon { MOCHI, PHONE, LINK }

/**
 * The floating tab bar: a glass pill above the content; the selected highlight slides to the tab with
 * a spring (it moves from where it is, so quick taps redirect it smoothly).
 */
@Composable
fun FloatingTabBar(labels: List<String>, icons: List<TabIcon>, selected: Int, onSelect: (Int) -> Unit, modifier: Modifier = Modifier) {
    val reduced = remember { reducedMotion() }
    BoxWithConstraints(
        modifier.fillMaxWidth().height(64.dp)
            .clip(RoundedCornerShape(32.dp))
            .background(Observatory.Bar)
            .border(1.dp, Observatory.Star.copy(alpha = 0.10f), RoundedCornerShape(32.dp)),
    ) {
        val itemW = maxWidth / labels.size
        val x by animateDpAsState(itemW * selected, if (reduced) spring(stiffness = Spring.StiffnessHigh) else spring(dampingRatio = 0.78f, stiffness = Spring.StiffnessMediumLow), label = "tab")
        Box(Modifier.offset(x = x).width(itemW).fillMaxHeight().padding(6.dp).clip(RoundedCornerShape(26.dp)).background(Observatory.Gold.copy(alpha = 0.16f)))
        Row(Modifier.fillMaxSize()) {
            labels.forEachIndexed { i, label ->
                val on = i == selected
                val interaction = remember { MutableInteractionSource() }
                Column(
                    Modifier.width(itemW).fillMaxHeight()
                        .pressDip(interaction)
                        .clickable(interaction, indication = null, role = Role.Tab) { onSelect(i) }
                        .semantics { this.selected = on; contentDescription = label },
                    horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
                ) {
                    val tint = if (on) Observatory.Gold else Observatory.Dim
                    Canvas(Modifier.size(22.dp)) { drawTabIcon(icons[i], tint) }
                    Text(label, style = Type.label.copy(color = tint, letterSpacing = 0.04.em, fontSize = 11.sp), modifier = Modifier.padding(top = 2.dp))
                }
            }
        }
    }
}

/** Line icons drawn in code (no stock icon set): a cloud, a phone, a laptop link. */
private fun DrawScope.drawTabIcon(icon: TabIcon, c: Color) {
    val w = size.width; val s = Stroke(width = w * 0.09f, cap = StrokeCap.Round)
    when (icon) {
        TabIcon.MOCHI -> {
            val p = Path().apply {
                moveTo(w * 0.18f, w * 0.78f); lineTo(w * 0.82f, w * 0.78f)
                cubicTo(w * 1.02f, w * 0.78f, w * 1.0f, w * 0.48f, w * 0.80f, w * 0.48f)
                cubicTo(w * 0.80f, w * 0.20f, w * 0.40f, w * 0.14f, w * 0.36f, w * 0.40f)
                cubicTo(w * 0.10f, w * 0.36f, w * 0.0f, w * 0.78f, w * 0.18f, w * 0.78f); close()
            }
            drawPath(p, c, style = s)
            drawCircle(c, w * 0.045f, Offset(w * 0.42f, w * 0.58f)); drawCircle(c, w * 0.045f, Offset(w * 0.60f, w * 0.58f))
        }
        TabIcon.PHONE -> {
            drawRoundRect(c, Offset(w * 0.28f, w * 0.06f), Size(w * 0.44f, w * 0.88f), CornerRadius(w * 0.1f), style = s)
            drawLine(c, Offset(w * 0.44f, w * 0.80f), Offset(w * 0.56f, w * 0.80f), strokeWidth = w * 0.09f, cap = StrokeCap.Round)
        }
        TabIcon.LINK -> {
            drawRoundRect(c, Offset(w * 0.14f, w * 0.18f), Size(w * 0.72f, w * 0.48f), CornerRadius(w * 0.06f), style = s)
            drawLine(c, Offset(w * 0.04f, w * 0.80f), Offset(w * 0.96f, w * 0.80f), strokeWidth = w * 0.09f, cap = StrokeCap.Round)
        }
    }
}

/** Space the floating tab bar takes at the bottom of scrolling screens. */
val TabBarClearance: Dp = 96.dp
