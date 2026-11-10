package dev.blaise.leonis.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.Card
import androidx.compose.material3.CardDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.blaise.leonis.remote.Approval
import dev.blaise.leonis.remote.RemoteSession
import dev.blaise.leonis.remote.Risk
import kotlinx.coroutines.delay

/**
 * One pending approval: risk colour, tool, preview and args, with Allow/Deny. DANGEROUS needs a
 * second "Yes, do it" tap whose button stays disabled for 2 s. A truncated call cannot be
 * reviewed here: Allow is disabled and only Deny is offered.
 */
@Composable
fun ApprovalCard(a: Approval, onAllow: () -> Unit, onDeny: () -> Unit, onBack: () -> Unit) {
    val colour = Observatory.risk(a.risk)
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    val armedUntil = a.armedUntil
    LaunchedEffect(armedUntil) {
        if (armedUntil != null) {
            while (System.currentTimeMillis() < armedUntil) {
                delay(100)
                now = System.currentTimeMillis()
            }
            now = System.currentTimeMillis()
        }
    }

    Card(
        colors = CardDefaults.cardColors(containerColor = Observatory.PanelHigh),
        modifier = Modifier.fillMaxWidth(),
    ) {
        Row(modifier = Modifier.height(IntrinsicSize.Min)) {
            Box(Modifier.width(6.dp).fillMaxHeight().background(colour))
            Column(modifier = Modifier.padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text("${a.risk.name} · ${a.name}", color = colour, fontWeight = FontWeight.Bold)
                if (a.description.isNotBlank()) Text(a.description, style = MaterialTheme.typography.bodySmall, color = Observatory.Dim)
                a.preview?.let { Text(it, fontFamily = FontFamily.Monospace, style = MaterialTheme.typography.bodyMedium) }
                Text(
                    a.args,
                    fontFamily = FontFamily.Monospace,
                    style = MaterialTheme.typography.bodySmall,
                    color = Observatory.Dim,
                    modifier = Modifier.heightIn(max = 140.dp).verticalScroll(rememberScrollState()),
                )
                if (a.truncated) {
                    Text(RemoteSession.TRUNCATED_TEXT, color = Observatory.Gold)
                }
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (a.awaitingSecondTap && armedUntil != null) {
                        Button(
                            onClick = onAllow,
                            enabled = now >= armedUntil,
                            colors = ButtonDefaults.buttonColors(containerColor = Observatory.Danger),
                        ) { Text("Yes, do it") }
                        TextButton(onClick = onBack) { Text("Back") }
                    } else {
                        Button(onClick = onAllow, enabled = a.canAllow) { Text("Allow") }
                    }
                    OutlinedButton(onClick = onDeny) { Text("Deny") }
                }
                if (a.risk == Risk.DANGEROUS && !a.awaitingSecondTap && a.canAllow) {
                    Text("Dangerous: you will be asked once more.", style = MaterialTheme.typography.bodySmall, color = Observatory.Danger)
                }
            }
        }
    }
}
