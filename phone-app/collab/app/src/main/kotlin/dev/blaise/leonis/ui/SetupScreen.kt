package dev.blaise.leonis.ui

import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.background
import androidx.compose.animation.togetherWith
import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PowerManager
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.material3.Button
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.currentStateAsState
import dev.blaise.leonis.mochi.MochiCanvas
import dev.blaise.leonis.mochi.brain.BrainPrefs
import dev.blaise.leonis.mochi.MochiFrame
import dev.blaise.leonis.mochi.SkyState
import dev.blaise.mochi.Mood
import dev.blaise.mochi.MoodAnimator

/**
 * One permission at a time, each with a line of why and a Skip (design §8). Plans 2 and 3 add their
 * steps to [steps]. Steps already granted are skipped; the list re-checks when the user comes back.
 */
data class SetupStep(
    val title: String,
    val why: String,
    val button: String,
    val granted: (Context) -> Boolean,
    val request: (Context, launch: (String) -> Unit) -> Unit,
)

fun setupSteps(): List<SetupStep> = listOf(
    SetupStep(
        "Let Mochi float over your apps", "Mochi is a small buddy that lives at the edge of your screen. Android asks you to allow it.", "Allow",
        granted = { Settings.canDrawOverlays(it) },
        request = { c, _ -> runCatching { c.startActivity(Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION, Uri.parse("package:${c.packageName}"))) } },
    ),
    SetupStep(
        "Keep Mochi awake", "One UI closes background apps to save power. This keeps Mochi with you.", "Keep awake",
        granted = { it.getSystemService(PowerManager::class.java).isIgnoringBatteryOptimizations(it.packageName) },
        request = { c, _ -> runCatching { c.startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:${c.packageName}"))) }
            .recoverCatching { c.startActivity(Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)) } },
    ),
    SetupStep(
        "Let Mochi speak", "Mochi says things in a quiet notification: a nudge, a reminder, or that it is resting.", "Allow",
        granted = { it.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED && it.getSystemService(NotificationManager::class.java).areNotificationsEnabled() },
        request = { _, launch -> launch(Manifest.permission.POST_NOTIFICATIONS) },
    ),
    SetupStep(
        "Give Mochi a mind", "Mochi thinks through a model service with your own free key. Get one at aistudio.google.com/apikey, then paste it in the Phone tab under Mochi's mind. You can skip this for now.", "Get a free key",
        granted = { BrainPrefs(it).hasKey },
        request = { c, _ -> runCatching { c.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://aistudio.google.com/apikey"))) } },
    ),
    SetupStep(
        "Let the swipe summon Mochi", "Make Spectre your Digital assistant app and the corner swipe (or holding Home) opens Mochi instead of Gemini. \"Hand to Gemini\" in Mochi's sheet still gets you there.", "Choose Spectre",
        granted = ::isAssistant,
        request = { c, _ -> runCatching { c.startActivity(Intent(Settings.ACTION_VOICE_INPUT_SETTINGS)) }.recoverCatching { c.startActivity(Intent(Settings.ACTION_SETTINGS)) } },
    ),
)

/** Is Spectre the device's current assistant? (The secure setting holds the component's flattened name.) */
fun isAssistant(context: Context): Boolean =
    Settings.Secure.getString(context.contentResolver, "assistant")?.startsWith(context.packageName + "/") == true

@Composable
fun SetupScreen(onDone: () -> Unit) {
    val context = LocalContext.current
    val steps = remember { setupSteps() }
    var index by remember { mutableIntStateOf(steps.indexOfFirst { !it.granted(context) }) }
    var tick by remember { mutableIntStateOf(0) }
    val lifecycle by LocalLifecycleOwner.current.lifecycle.currentStateAsState()
    val permission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { tick++ }
    val animator = remember { MoodAnimator().apply { set(Mood.LISTENING, 0.0) } }
    val look = remember { SkyState.look(context) }

    // Coming back from a system settings screen re-checks the current step; finished steps advance, the end calls onDone.
    LaunchedEffect(index, tick, lifecycle) {
        if (index !in steps.indices) { onDone(); return@LaunchedEffect }
        if (steps[index].granted(context)) index = steps.drop(index + 1).indexOfFirst { !it.granted(context) }.let { if (it < 0) steps.size else index + 1 + it }
    }
    val step = steps.getOrNull(index) ?: return
    val reduced = remember { dev.blaise.leonis.mochi.reducedMotion() }
    Column(Modifier.fillMaxSize().padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        dev.blaise.leonis.mochi.LiveMochi(look, dev.blaise.mochi.Mood.IDLE, Modifier.size(200.dp).clip(androidx.compose.foundation.shape.RoundedCornerShape(40.dp)), sky = true, description = "Mochi")
        Spacer(Modifier.height(24.dp))
        // Progress: one dot per step, the current one long and gold.
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            steps.indices.forEach { i ->
                val w by androidx.compose.animation.core.animateDpAsState(if (i == index) 22.dp else 7.dp, androidx.compose.animation.core.spring(dampingRatio = 0.8f), label = "dot")
                androidx.compose.foundation.layout.Box(Modifier.height(7.dp).width(w).clip(androidx.compose.foundation.shape.RoundedCornerShape(4.dp)).background(if (i <= index) Observatory.Gold else Observatory.Panel))
            }
        }
        Spacer(Modifier.height(18.dp))
        // Each step slides in from the right as the last one leaves to the left (one path, both ways).
        androidx.compose.animation.AnimatedContent(
            targetState = index, label = "step",
            transitionSpec = {
                if (reduced) androidx.compose.animation.fadeIn() togetherWith androidx.compose.animation.fadeOut()
                else (androidx.compose.animation.slideInHorizontally(androidx.compose.animation.core.spring(dampingRatio = 0.9f, stiffness = androidx.compose.animation.core.Spring.StiffnessMediumLow)) { it / 4 } + androidx.compose.animation.fadeIn()) togetherWith
                    (androidx.compose.animation.slideOutHorizontally { -it / 4 } + androidx.compose.animation.fadeOut())
            },
        ) { i ->
            val st = steps.getOrNull(i) ?: return@AnimatedContent
            Column(Modifier.glass(), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("STEP ${i + 1} OF ${steps.size}", style = Type.label)
                Text(st.title, style = Type.title)
                Text(st.why, style = MaterialTheme.typography.bodyLarge, color = Observatory.Star.copy(alpha = 0.74f))
                Spacer(Modifier.height(6.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Button(onClick = { st.request(context) { permission.launch(it) } }, modifier = Modifier.weight(1f).height(52.dp)) { Text(st.button) }
                    // The copy sliding out keeps its buttons for a moment: only the current step's Skip counts.
                    TextButton(onClick = { if (i == index) index++ }) { Text("Skip") }
                }
            }
        }
    }
}
