package dev.blaise.leonis.ui

import android.app.TimePickerDialog
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.MaterialTheme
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
import dev.blaise.leonis.ghost.SkyAlarm
import dev.blaise.leonis.ghost.care.CarePrefs
import dev.blaise.ghost.care.NudgeKind

/** Phone tab: what Ghost speaks up about on its own (design §6), each one switchable, plus bedtime. */
@Composable
fun CareSection() {
    val context = LocalContext.current
    val prefs = remember { CarePrefs(context) }
    var bedtime by remember { mutableStateOf(prefs.bedtimeMin) }

    GlassCard(number = "04", title = "Care") {
        Text("Short lines beside the buddy, at most one every 20 minutes and none in quiet hours (bedtime to 06:30). Nothing is sent anywhere.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
        for ((kind, title, body) in ROWS) {
            var on by remember { mutableStateOf(prefs.isOn(kind)) }
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                Column(Modifier.weight(1f).padding(end = 12.dp)) {
                    Text(title, style = MaterialTheme.typography.bodyLarge)
                    Text(body, color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
                }
                Switch(checked = on, onCheckedChange = { on = it; prefs.setOn(kind, it); if (kind == NudgeKind.BEDTIME) SkyAlarm.refreshAll(context) })
            }
        }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Column(Modifier.weight(1f).padding(end = 12.dp)) {
                Text("Bedtime", style = MaterialTheme.typography.bodyLarge)
                Text("Goodnight, a sleepy Ghost and a night sky from here until 06:30.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
            }
            TextButton(onClick = {
                TimePickerDialog(context, { _, h, m ->
                    bedtime = h * 60 + m; prefs.bedtimeMin = bedtime
                    SkyAlarm.refreshAll(context); SkyAlarm.schedule(context)
                }, bedtime / 60, bedtime % 60, true).show()
            }) { Text("%02d:%02d".format(bedtime / 60, bedtime % 60)) }
        }
    }
}

private val ROWS = listOf(
    Triple(NudgeKind.BATTERY, "Low battery", "At 15 % and not charging: \"Plug me in?\""),
    Triple(NudgeKind.STORAGE, "Low storage", "Under 2 GB free, once a day, with a tap to Storage."),
    Triple(NudgeKind.BEDTIME, "Bedtime", "Goodnight once, at your bedtime."),
    Triple(NudgeKind.SCREEN_TIME, "Screen time", "A yawn every hour after 3 hours on screen. Needs Screen time access."),
    Triple(NudgeKind.MORNING, "Morning check-in", "First unlock after 05:00: notifications, battery, your first event."),
    Triple(NudgeKind.TRIAGE, "Sort my notifications", "Back after 30 minutes with 3 or more new: one line, tap for the list. Needs Notification access."),
)
