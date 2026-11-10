package dev.blaise.leonis.ui

import android.content.Intent
import android.content.pm.PackageManager
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Checkbox
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SegmentedButton
import androidx.compose.material3.SegmentedButtonDefaults
import androidx.compose.material3.SingleChoiceSegmentedButtonRow
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import dev.blaise.leonis.mochi.BuddySize
import dev.blaise.leonis.mochi.MochiPrefs
import dev.blaise.mochi.Hemisphere
import dev.blaise.mochi.Season

/** The Phone tab, Plan 1: the buddy's own settings. Plans 2 and 3 add the jobs checklist, nudges and setup. */
@Composable
fun PhoneTab(onSetupAgain: () -> Unit, onPrefsChanged: () -> Unit) {
    val context = LocalContext.current
    val prefs = remember { MochiPrefs(context) }
    var buddyOn by remember { mutableStateOf(prefs.buddyOn) }
    var size by remember { mutableStateOf(prefs.size) }
    var seasonChoice by remember { mutableStateOf(seasonChoiceOf(prefs)) }
    var quiet by remember { mutableStateOf(prefs.quietApps) }
    var mochiOff by remember { mutableStateOf(prefs.mochiOff) }
    var pickingQuiet by remember { mutableStateOf(false) }
    var identity by remember { mutableStateOf(prefs.identity) }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(top = 20.dp, bottom = TabBarClearance), verticalArrangement = Arrangement.spacedBy(16.dp)) {
        Column(Modifier.padding(horizontal = 4.dp, vertical = 6.dp)) {
            Text("YOUR PHONE", style = Type.label)
            Text("Mochi, set up your way", style = Type.display)
        }

        GlassCard(number = "01", title = "Buddy") {
            Text("Who answers", style = MaterialTheme.typography.titleSmall)
            Text("A collaboration: keep Mochi, Spectre's cloud, or switch to Ghost-Prime. The floating buddy, the icon and the look follow your choice.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
            @OptIn(androidx.compose.material3.ExperimentalMaterial3Api::class)
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                dev.blaise.leonis.mochi.Identity.values().forEachIndexed { i, id ->
                    SegmentedButton(
                        selected = identity == id,
                        onClick = { identity = id; prefs.identity = id; dev.blaise.leonis.mochi.IdentityState.load(context); onPrefsChanged() },
                        shape = SegmentedButtonDefaults.itemShape(i, dev.blaise.leonis.mochi.Identity.values().size),
                    ) { Text(if (id == dev.blaise.leonis.mochi.Identity.MOCHI) "Mochi" else "Ghost-Prime") }
                }
            }
            SettingRow("Floating Mochi", "Floats over your apps. Drag it, flick it, long-press it.") {
                Switch(checked = buddyOn, onCheckedChange = {
                    buddyOn = it; prefs.buddyOn = it; onPrefsChanged()
                    if (it && !android.provider.Settings.canDrawOverlays(context)) runCatching { context.startActivity(Intent(android.provider.Settings.ACTION_MANAGE_OVERLAY_PERMISSION, android.net.Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
                })
            }
            Text("Size", style = MaterialTheme.typography.titleSmall)
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                BuddySize.values().forEachIndexed { i, s ->
                    SegmentedButton(selected = size == s, onClick = { size = s; prefs.size = s; onPrefsChanged() }, shape = SegmentedButtonDefaults.itemShape(i, BuddySize.values().size)) { Text(s.name) }
                }
            }
            Text("Season", style = MaterialTheme.typography.titleSmall)
            Text("Mochi follows the calendar: spring Mar–May, summer Jun–Aug, autumn Sep–Nov, winter Dec–Feb. Flip it for the southern half of the world, or pin one.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
            @OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
            androidx.compose.foundation.layout.FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SEASON_CHOICES.forEach { c ->
                    androidx.compose.material3.FilterChip(selected = seasonChoice == c, onClick = { seasonChoice = c; c.apply(prefs); onPrefsChanged() }, label = { Text(c.label) })
                }
            }
            SettingRow("Quiet apps", if (quiet.isEmpty()) "Mochi parks at the edge in games and fullscreen video. Add apps where it should also keep out of the way." else "${quiet.size} app${if (quiet.size == 1) "" else "s"}") {
                TextButton(onClick = { pickingQuiet = true }) { Text("Choose") }
            }
        }

        BrainSection()
        CareSection()

        GlassCard(number = "05", title = "Mochi") {
            SettingRow("Play the opening", "Mochi's shooting-star opening, now. It also plays when you open Spectre from its icon (at most every 20 minutes).") {
                TextButton(onClick = {
                    dev.blaise.leonis.ui.IntroOnce.forced = true
                    context.startActivity(Intent(context, dev.blaise.leonis.MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TASK))
                }) { Text("Play") }
            }
            SettingRow("Set up Mochi again", "The permission walk-through, from the start.") {
                TextButton(onClick = onSetupAgain) { Text("Open") }
            }
            SettingRow("Mochi off entirely", "Stops the buddy and everything Mochi does in the background.") {
                Switch(checked = mochiOff, onCheckedChange = { mochiOff = it; prefs.mochiOff = it; onPrefsChanged() })
            }
        }
    }

    if (pickingQuiet) {
        val apps = remember { launcherApps(context) }
        var chosen by remember { mutableStateOf(quiet) }
        AlertDialog(
            onDismissRequest = { pickingQuiet = false },
            confirmButton = { TextButton(onClick = { quiet = chosen; prefs.quietApps = chosen; onPrefsChanged(); pickingQuiet = false }) { Text("Save") } },
            dismissButton = { TextButton(onClick = { pickingQuiet = false }) { Text("Cancel") } },
            title = { Text("Quiet apps") },
            text = {
                Column(Modifier.verticalScroll(rememberScrollState())) {
                    apps.forEach { (label, pkg) ->
                        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                            Checkbox(checked = pkg in chosen, onCheckedChange = { on -> chosen = if (on) chosen + pkg else chosen - pkg })
                            Text(label)
                        }
                    }
                }
            },
        )
    }
}

@Composable
private fun SettingRow(title: String, body: String, control: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(title, style = MaterialTheme.typography.titleSmall)
            Text(body, color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
        }
        control()
    }
}

private data class SeasonChoice(val label: String, val hemisphere: Hemisphere, val pinned: Season?) {
    fun apply(p: MochiPrefs) { p.hemisphere = hemisphere; p.pinnedSeason = pinned }
}

private val SEASON_CHOICES = listOf(
    SeasonChoice("Calendar · North", Hemisphere.NORTH, null),
    SeasonChoice("Calendar · South", Hemisphere.SOUTH, null),
    SeasonChoice("Spring", Hemisphere.NORTH, Season.SPRING),
    SeasonChoice("Summer", Hemisphere.NORTH, Season.SUMMER),
    SeasonChoice("Autumn", Hemisphere.NORTH, Season.AUTUMN),
    SeasonChoice("Winter", Hemisphere.NORTH, Season.WINTER),
)

private fun seasonChoiceOf(p: MochiPrefs): SeasonChoice =
    SEASON_CHOICES.firstOrNull { it.pinned != null && it.pinned == p.pinnedSeason }
        ?: SEASON_CHOICES.first { it.pinned == null && it.hemisphere == p.hemisphere }

/** Launcher apps as (label, package), sorted by label; the manifest's <queries> makes them visible. */
fun launcherApps(context: android.content.Context): List<Pair<String, String>> {
    val pm = context.packageManager
    return pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), PackageManager.MATCH_ALL)
        .map { it.loadLabel(pm).toString() to it.activityInfo.packageName }
        .filter { it.second != context.packageName }
        .distinctBy { it.second }
        .sortedBy { it.first.lowercase() }
}
