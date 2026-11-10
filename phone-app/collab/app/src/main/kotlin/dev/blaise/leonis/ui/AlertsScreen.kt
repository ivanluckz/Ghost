package dev.blaise.leonis.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.blaise.leonis.remote.Budget
import dev.blaise.leonis.remote.RelayAlert
import dev.blaise.leonis.remote.State

/** The unread alerts from the desktop, each with mark seen. */
@Composable
fun AlertsScreen(state: State, vm: RemoteViewModel) {
    Column(Modifier.fillMaxSize().padding(12.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Unread alerts (${state.alerts.size})", style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
            if (state.alerts.isNotEmpty()) TextButton(onClick = { vm.seen("all") }) { Text("Mark all seen") }
        }
        if (state.alerts.isEmpty()) {
            Text("Nothing unread. Sync to fetch the inbox from the desktop.", color = Observatory.Dim, modifier = Modifier.padding(top = 16.dp))
            TextButton(onClick = { vm.sync() }) { Text("Sync") }
        }
        LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            items(state.alerts, key = { it.id }) { a -> AlertRow(a) { vm.seen(a.id) } }
        }
    }
}

@Composable
private fun AlertRow(a: RelayAlert, onSeen: () -> Unit) {
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).background(Observatory.Panel, RoundedCornerShape(8.dp))) {
        Box(Modifier.width(5.dp).fillMaxHeight().background(Observatory.level(a.level)))
        Column(Modifier.weight(1f).padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            Text(a.title, fontWeight = FontWeight.Bold)
            if (a.body.isNotBlank()) Text(a.body, style = MaterialTheme.typography.bodyMedium)
            Text(listOfNotNull(a.level.name.lowercase(), a.source, a.createdAt.take(16).replace('T', ' ')).joinToString(" · "),
                style = MaterialTheme.typography.bodySmall, color = Observatory.Dim)
        }
        TextButton(onClick = onSeen, modifier = Modifier.align(Alignment.CenterVertically)) { Text("Seen") }
    }
}

/** The link to the desktop: state, budgets, "Stay connected" and forgetting the pairing. */
@Composable
fun LinkScreen(state: State, connected: Boolean, vm: RemoteViewModel) {
    var stay by remember { mutableStateOf(vm.stayConnected) }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Desktop link", style = MaterialTheme.typography.titleMedium, color = Observatory.Gold)
        Text("State: ${state.phase.name.lowercase()} · stream ${if (connected) "open" else "closed"}")
        Text("Relay server: ${state.server}", color = Observatory.Dim)
        val now = System.currentTimeMillis()
        Text("Phone messages left today: ${Budget.remaining(state.budget, now)} of ${Budget.DAILY}", color = Observatory.Dim)
        state.hostBudget?.let { Text("Desktop messages left today: $it", color = Observatory.Dim) }
        if (kotlin.math.abs(state.skewMs) > 2 * 60_000L) {
            Text("This phone's clock is ${state.skewMs / 60_000L} min off the desktop's; requests are stamped with the desktop's time.", color = Observatory.Gold)
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("Stay connected")
                Text("Keep the stream open in the background (otherwise it closes 2 min after an answer; alerts still arrive every 15 min).",
                    style = MaterialTheme.typography.bodySmall, color = Observatory.Dim)
            }
            Switch(checked = stay, onCheckedChange = { stay = it; vm.stayConnected = it })
        }
        PhoneControlSection()                                     // v2 P7
        Spacer(Modifier.height(8.dp))
        OutlinedButton(onClick = { vm.forget() }) { Text("Forget this pairing") }
        Text("Unpair on the desktop too (`leonis phone unpair`).", style = MaterialTheme.typography.bodySmall, color = Observatory.Dim)
    }
}
