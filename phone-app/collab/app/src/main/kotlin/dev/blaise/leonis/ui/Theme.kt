package dev.blaise.leonis.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import dev.blaise.leonis.ghost.Identity
import dev.blaise.leonis.ghost.IdentityState
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import dev.blaise.leonis.remote.AlertLevel
import dev.blaise.leonis.remote.Risk

/** One complete set of app colours. The app wears exactly one at a time and cross-fades between them. */
data class Skin(
    val night: Color, val deep: Color, val gold: Color, val panel: Color, val panelHigh: Color,
    val star: Color, val dim: Color, val safe: Color, val danger: Color, val cream: Color, val glow: Color,
    val onAccent: Color, val bar: Color, val light: Boolean,
)

object Skins {
    /** Ghost's dusk: twilight blue to plum, amber, cream. */
    val GHOST = Skin(
        night = Color(0xFF1D1934), deep = Color(0xFF110E22), gold = Color(0xFFFFB547), panel = Color(0xFF2E2E5C), panelHigh = Color(0xFF3A3A70),
        star = Color(0xFFFBF3EA), dim = Color(0xFFA08F92), safe = Color(0xFF7AD3A8), danger = Color(0xFFFF6B6B), cream = Color(0xFFFFE3A6), glow = Color(0xFFFF9A2E),
        onAccent = Color(0xFF1D1934), bar = Color(0xF7201C3A), light = false,
    )
    /** Ghost-Prime night (kit `--gp-*`): crimson on near-black. The accent here is the kit's ink red, made for text on dark. */
    val GHOST_NIGHT = Skin(
        night = Color(0xFF070708), deep = Color(0xFF050505), gold = Color(0xFFFF4A63), panel = Color(0xFF16141A), panelHigh = Color(0xFF221A1E),
        star = Color(0xFFF6F0F1), dim = Color(0xFFA89C9F), safe = Color(0xFF7AD3A8), danger = Color(0xFFFF8A5C), cream = Color(0xFFFFB3BF), glow = Color(0xFFE0102F),
        onAccent = Color(0xFF14060A), bar = Color(0xF70D0B0E), light = false,
    )
    /** Ghost-Prime day: deep red on near-white. */
    val GHOST_DAY = Skin(
        night = Color(0xFFF6F2F3), deep = Color(0xFFEBE4E6), gold = Color(0xFFA30018), panel = Color(0xFFEBE4E6), panelHigh = Color(0xFFFFFFFF),
        star = Color(0xFF1B0B0F), dim = Color(0xFF716267), safe = Color(0xFF1F7A54), danger = Color(0xFFB3261E), cream = Color(0xFF927379), glow = Color(0xFFE0102F),
        onAccent = Color(0xFFFFF8F6), bar = Color(0xF7FFFFFF), light = true,
    )

    fun lerp(a: Skin, b: Skin, t: Float): Skin {
        fun c(x: Color, y: Color) = androidx.compose.ui.graphics.lerp(x, y, t)
        return Skin(c(a.night, b.night), c(a.deep, b.deep), c(a.gold, b.gold), c(a.panel, b.panel), c(a.panelHigh, b.panelHigh), c(a.star, b.star), c(a.dim, b.dim),
            c(a.safe, b.safe), c(a.danger, b.danger), c(a.cream, b.cream), c(a.glow, b.glow), c(a.onAccent, b.onAccent), c(a.bar, b.bar), if (t < 0.5f) a.light else b.light)
    }

    fun of(identity: Identity, systemDark: Boolean): Skin = when (identity) {
        Identity.GHOST -> if (systemDark) GHOST_NIGHT else GHOST_DAY
        Identity.CLOUD -> GHOST
    }
}

/**
 * The app's colours, read everywhere by their old names. They now come from the active [Skin]
 * (Ghost's dusk, or Ghost-Prime night/day), held in snapshot state so every screen follows a switch.
 */
object Observatory {
    var skin by mutableStateOf(Skins.GHOST)
        internal set

    val Night get() = skin.night
    val Deep get() = skin.deep
    val Gold get() = skin.gold
    val Panel get() = skin.panel
    val PanelHigh get() = skin.panelHigh
    val Star get() = skin.star
    val Dim get() = skin.dim
    val Safe get() = skin.safe
    val Danger get() = skin.danger
    val Cream get() = skin.cream
    val Glow get() = skin.glow
    val OnAccent get() = skin.onAccent
    val Bar get() = skin.bar

    /** Before the first frame: the right skin at once (no flash of the other identity). */
    fun prime(context: android.content.Context) {
        IdentityState.load(context)
        val dark = context.resources.configuration.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK == android.content.res.Configuration.UI_MODE_NIGHT_YES
        skin = Skins.of(IdentityState.current, dark)
    }

    fun risk(r: Risk): Color = when (r) {
        Risk.SAFE -> Safe
        Risk.CONFIRM -> Gold
        Risk.DANGEROUS -> Danger
    }

    fun level(l: AlertLevel): Color = when (l) {
        AlertLevel.INFO -> Dim
        AlertLevel.WARN -> Gold
        AlertLevel.ACTION -> Danger
    }
}

/** Large titles in the serif (titleLarge and up); everything smaller stays in the system sans. */
private val typography = androidx.compose.material3.Typography().let { t ->
    t.copy(
        displaySmall = t.displaySmall.copy(fontFamily = Serif, letterSpacing = (-0.02).em),
        headlineLarge = t.headlineLarge.copy(fontFamily = Serif, letterSpacing = (-0.015).em),
        headlineMedium = t.headlineMedium.copy(fontFamily = Serif, letterSpacing = (-0.01).em),
        headlineSmall = t.headlineSmall.copy(fontFamily = Serif),
        titleLarge = t.titleLarge.copy(fontFamily = Serif, fontSize = 28.sp, lineHeight = 32.sp, letterSpacing = (-0.01).em),
    )
}

@Composable
fun LeonisTheme(content: @Composable () -> Unit) {
    // The skin follows the identity (and, for Ghost-Prime, the phone's dark mode) with a cross-fade.
    val target = Skins.of(IdentityState.current, androidx.compose.foundation.isSystemInDarkTheme())
    LaunchedEffect(target) {
        val from = Observatory.skin
        if (from == target) return@LaunchedEffect
        if (dev.blaise.leonis.ghost.reducedMotion()) { Observatory.skin = target; return@LaunchedEffect }
        androidx.compose.animation.core.animate(0f, 1f, animationSpec = androidx.compose.animation.core.tween(420)) { v, _ -> Observatory.skin = Skins.lerp(from, target, v) }
        Observatory.skin = target
    }
    val k = Observatory.skin
    val scheme = if (k.light) androidx.compose.material3.lightColorScheme(
        primary = k.gold, onPrimary = k.onAccent, secondary = k.gold, onSecondary = k.onAccent, background = k.night, onBackground = k.star,
        surface = k.night, onSurface = k.star, surfaceVariant = k.panel, onSurfaceVariant = k.dim, surfaceContainer = k.panel, surfaceContainerHigh = k.panelHigh,
        surfaceContainerHighest = k.panel, secondaryContainer = k.panel, onSecondaryContainer = k.star, outline = k.dim, error = k.danger,
    ) else darkColorScheme(
        primary = k.gold, onPrimary = k.onAccent, secondary = k.gold, onSecondary = k.onAccent, background = k.night, onBackground = k.star,
        surface = k.night, onSurface = k.star, surfaceVariant = k.panel, onSurfaceVariant = k.dim, surfaceContainer = k.panel, surfaceContainerHigh = k.panelHigh,
        error = k.danger,
    )
    MaterialTheme(colorScheme = scheme, typography = typography, content = content)
}
