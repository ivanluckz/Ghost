package dev.blaise.leonis.ui

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.blaise.leonis.control.PhoneControl

/** v2 P7: the Link tab's Phone control section — toggle, accessibility settings, status, Stop. */
@Composable
fun PhoneControlSection() {
    val context = LocalContext.current
    val s by PhoneControl.status.collectAsStateWithLifecycle()
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("Phone control", style = MaterialTheme.typography.titleMedium, color = Observatory.Gold)
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Let the laptop control this phone")
                Text(
                    "The desktop can read the screen and tap, swipe and type — only over your home network, and only while this is on " +
                        "and the accessibility service is enabled. Banking, payment, password-manager apps, Settings and password fields always ask on the desktop first.",
                    style = MaterialTheme.typography.bodySmall, color = Observatory.Dim,
                )
            }
            Switch(checked = s.enabled, onCheckedChange = { PhoneControl.setEnabled(it) })
        }
        val status = when {
            s.sessionActive -> "The laptop is controlling this phone"
            s.stoppedByUser -> "Stopped by you — turn it on again to allow control"
            !s.enabled -> "Off"
            !s.serviceOn -> "Waiting for the accessibility service (Settings → Accessibility → Spectre: Mochi and phone control)"
            else -> "Ready"
        }
        Text("Status: $status", color = if (s.sessionActive) Observatory.Gold else Observatory.Dim)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton(onClick = {
                context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }) { Text("Accessibility settings") }
            if (s.sessionActive) OutlinedButton(onClick = { PhoneControl.stop() }) { Text("Stop") }
        }
    }
}
