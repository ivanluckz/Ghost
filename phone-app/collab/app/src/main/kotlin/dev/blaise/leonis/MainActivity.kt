package dev.blaise.leonis

import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.isImeVisible
import androidx.compose.ui.unit.dp
import androidx.compose.ui.Alignment
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.clickable
import androidx.compose.foundation.background
import androidx.compose.animation.togetherWith
import dev.blaise.leonis.ui.TabBarClearance
import dev.blaise.leonis.ui.TabIcon
import dev.blaise.leonis.ui.FloatingTabBar
import dev.blaise.leonis.ui.SkyGround
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.MutableIntState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.blaise.leonis.mochi.MochiPrefs
import dev.blaise.leonis.mochi.MochiService
import dev.blaise.leonis.mochi.MochiWidget
import dev.blaise.leonis.mochi.SkyAlarm
import dev.blaise.leonis.remote.Phase
import dev.blaise.leonis.ui.AlertsScreen
import dev.blaise.leonis.ui.ChatScreen
import dev.blaise.leonis.ui.LeonisTheme
import dev.blaise.leonis.ui.LinkScreen
import dev.blaise.leonis.ui.MochiTab
import dev.blaise.leonis.ui.Observatory
import dev.blaise.leonis.ui.PairScreen
import dev.blaise.leonis.ui.PhoneTab
import dev.blaise.leonis.ui.SetupScreen
import dev.blaise.leonis.ui.RemoteViewModel

/** Spectre on the phone: Mochi first, the phone's own settings, and the laptop link (Chat / Alerts / Link) last. */
class MainActivity : ComponentActivity() {
    private lateinit var vm: RemoteViewModel
    private val tab = mutableIntStateOf(TAB_MOCHI)
    private val linkSub = mutableIntStateOf(0)
    private val setupDone = mutableStateOf(false)

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        vm = ViewModelProvider(this)[RemoteViewModel::class.java]
        readTab(intent)
        addOnNewIntentListener { readTab(it) }
        SkyAlarm.schedule(this)
        setupDone.value = MochiPrefs(this).setupDone
        setContent {
            LeonisTheme {
                val showIntro = androidx.compose.runtime.remember { androidx.compose.runtime.mutableStateOf(savedInstanceState == null && dev.blaise.leonis.ui.IntroOnce.due(this@MainActivity, fromLauncher = intent?.hasCategory(Intent.CATEGORY_LAUNCHER) == true)) }
                SkyGround {
                    Box(Modifier.safeDrawingPadding()) {
                        val act = this@MainActivity
                        if (!setupDone.value) SetupScreen(onDone = {
                            MochiPrefs(act).setupDone = true
                            setupDone.value = true
                            if (MochiService.wanted(act)) MochiService.start(act)
                            SkyAlarm.schedule(act)
                        }) else Root(vm, tab, linkSub, onSetupAgain = { MochiPrefs(act).setupDone = false; setupDone.value = false })
                    }
                    // The opening plays over the app on a cold start, then lifts away (tap to skip).
                    if (showIntro.value) dev.blaise.leonis.ui.Intro { showIntro.value = false }
                }
            }
        }
    }

    /** TAB_CHAT and TAB_ALERTS (used by the relay notifications) open the Link tab on that sub-screen. */
    private fun readTab(i: Intent?) {
        when (val t = i?.getIntExtra(EXTRA_TAB, -1) ?: -1) {
            TAB_CHAT -> { tab.intValue = TAB_LINK; linkSub.intValue = 0 }
            TAB_ALERTS -> { tab.intValue = TAB_LINK; linkSub.intValue = 1 }
            TAB_LINK -> { tab.intValue = TAB_LINK; linkSub.intValue = 2 } // the phone-control notification
            TAB_MOCHI, TAB_PHONE -> tab.intValue = t
        }
    }

    override fun onStart() {
        super.onStart()
        vm.hold()
        vm.syncIfStale()
        if (MochiService.wanted(this)) MochiService.start(this)
    }

    override fun onStop() {
        vm.release()
        MochiWidget.updateAll(this) // settings may have changed; the icon switches later, from SkyAlarm or screen-off
        super.onStop()
    }

    companion object {
        const val EXTRA_TAB = "tab"
        const val TAB_MOCHI = 0
        const val TAB_PHONE = 1
        const val TAB_LINK = 2
        const val TAB_CHAT = 3
        const val TAB_ALERTS = 4
    }
}

@Composable
private fun Root(vm: RemoteViewModel, tab: MutableIntState, linkSub: MutableIntState, onSetupAgain: () -> Unit) {
    val state by vm.state.collectAsStateWithLifecycle()
    val connected by vm.connected.collectAsStateWithLifecycle()
    val reduced = androidx.compose.runtime.remember { dev.blaise.leonis.mochi.reducedMotion() }
    Box(Modifier.fillMaxSize()) {
        // Tabs slide in the direction of travel (enter and exit on the same path); reduced motion cross-fades.
        androidx.compose.animation.AnimatedContent(
            targetState = tab.intValue,
            transitionSpec = {
                val dir = if (targetState > initialState) 1 else -1
                val move = androidx.compose.animation.core.spring<androidx.compose.ui.unit.IntOffset>(dampingRatio = 0.9f, stiffness = androidx.compose.animation.core.Spring.StiffnessMediumLow)
                val fade = androidx.compose.animation.core.tween<Float>(220)
                if (reduced) androidx.compose.animation.fadeIn(fade) togetherWith androidx.compose.animation.fadeOut(fade)
                else (androidx.compose.animation.slideInHorizontally(move) { it * dir / 5 } + androidx.compose.animation.fadeIn(fade)) togetherWith
                    (androidx.compose.animation.slideOutHorizontally(move) { -it * dir / 5 } + androidx.compose.animation.fadeOut(fade))
            },
            label = "tabs",
            modifier = Modifier.fillMaxSize(),
        ) { t ->
            when (t) {
                MainActivity.TAB_PHONE -> { val ctx = androidx.compose.ui.platform.LocalContext.current; PhoneTab(onSetupAgain = onSetupAgain, onPrefsChanged = { MochiService.refresh(ctx) }) }
                MainActivity.TAB_LINK -> LinkTab(state, connected, vm, linkSub)
                else -> MochiTab()
            }
        }
        // Out of the way while the keyboard is up (it would sit on the focused field).
        @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
        val keyboard = WindowInsets.isImeVisible
        if (!keyboard) FloatingTabBar(
            listOf("Mochi", "Phone", "Link" + if (state.alerts.isNotEmpty()) " · ${state.alerts.size}" else ""),
            listOf(TabIcon.MOCHI, TabIcon.PHONE, TabIcon.LINK),
            tab.intValue, { tab.intValue = it },
            Modifier.align(Alignment.BottomCenter).padding(horizontal = 20.dp, vertical = 12.dp),
        )
    }
}

/** The laptop side, as it was: pairing until paired, then Chat / Alerts / Link. */
@Composable
private fun LinkTab(state: dev.blaise.leonis.remote.State, connected: Boolean, vm: RemoteViewModel, sub: MutableIntState) {
    if (state.phase != Phase.PAIRED) {
        PairScreen(state, null, null, onPair = vm::pair, onCancel = vm::cancelPairing, onForget = vm::forget)
        return
    }
    Column(Modifier.fillMaxSize().padding(bottom = TabBarClearance - 12.dp)) {
        TabBar(listOf("Chat", "Alerts (${state.alerts.size})", "Link"), sub.intValue) { sub.intValue = it }
        Box(Modifier.weight(1f)) {
            when (sub.intValue) {
                1 -> AlertsScreen(state, vm)
                2 -> LinkScreen(state, connected, vm)
                else -> ChatScreen(state, vm)
            }
        }
    }
}

@Composable
private fun TabBar(labels: List<String>, selected: Int, onSelect: (Int) -> Unit) {
    // The Link tab's own sections: a small segmented pill under the screen's top edge.
    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(20.dp)).background(Observatory.Panel.copy(alpha = 0.5f)).padding(4.dp)) {
        labels.forEachIndexed { i, label ->
            val on = selected == i
            Box(
                Modifier.weight(1f).clip(androidx.compose.foundation.shape.RoundedCornerShape(16.dp))
                    .background(if (on) Observatory.Gold.copy(alpha = 0.18f) else androidx.compose.ui.graphics.Color.Transparent)
                    .clickable(role = androidx.compose.ui.semantics.Role.Tab) { onSelect(i) }.padding(vertical = 9.dp),
                contentAlignment = Alignment.Center,
            ) { Text(label, color = if (on) Observatory.Gold else Observatory.Dim, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Normal) }
        }
    }
}
