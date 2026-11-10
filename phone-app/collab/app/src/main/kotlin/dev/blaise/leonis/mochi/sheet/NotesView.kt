package dev.blaise.leonis.mochi.sheet

import android.content.Intent
import android.provider.Settings
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.blaise.leonis.mochi.care.NoteStore
import dev.blaise.mochi.care.Note
import dev.blaise.mochi.care.Triage
import dev.blaise.leonis.ui.Observatory

/** The shade as Mochi sorts it: people first, newest next. Tap opens, a swipe clears. */
@Composable
fun NotesView() {
    val context = LocalContext.current
    val all by NoteStore.notes.collectAsStateWithLifecycle()
    val listener = NoteStore.listener
    val notes = Triage.sorted(Triage.relevant(all, context.packageName))
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Observatory.Panel).padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        when {
            listener == null -> {
                Text("I can't see your notifications yet. Turn on Notification access for Spectre and I'll sort them.", color = Observatory.Star)
                TextButton(onClick = { context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }) { Text("Turn on Notification access") }
            }
            notes.isEmpty() -> Text("All clear: nothing waiting.", color = Observatory.Star)
            else -> {
                Text(Triage.offerLine(notes) ?: "${notes.size} waiting", color = Observatory.Gold, style = MaterialTheme.typography.labelLarge)
                notes.take(MAX).forEach { n -> key(n.key) { NoteRow(n, onOpen = { NoteStore.listener?.open(n.key) }, onClear = { NoteStore.listener?.dismiss(n.key) == true }) } }
                if (notes.size > MAX) Text("and ${notes.size - MAX} more in the shade", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
                Text("Tap to open, swipe to clear.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

@Composable
private fun NoteRow(n: Note, onOpen: () -> Unit, onClear: () -> Boolean) {
    // Read the live callback each time: the listener may have reconnected since this row was first drawn.
    val clear by rememberUpdatedState(onClear)
    // A swipe only stays done when the shade really let go of it; otherwise the row springs back.
    val state = rememberSwipeToDismissBoxState(confirmValueChange = { v -> v == SwipeToDismissBoxValue.Settled || clear() })
    SwipeToDismissBox(
        state = state,
        backgroundContent = {
            Box(Modifier.fillMaxSize().clip(RoundedCornerShape(12.dp)).background(Observatory.Night).padding(horizontal = 14.dp), contentAlignment = Alignment.CenterEnd) {
                Text("Clear", color = Observatory.Dim, style = MaterialTheme.typography.labelMedium)
            }
        },
    ) {
        Column(
            Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Observatory.PanelHigh).clickable(onClickLabel = "Open", onClick = onOpen)
                .semantics { customActions = listOf(CustomAccessibilityAction("Clear") { clear() }) }
                .padding(horizontal = 12.dp, vertical = 8.dp),
        ) {
            Text(n.app + if (n.people) " · person" else "", color = if (n.people) Observatory.Gold else Observatory.Dim, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.SemiBold)
            n.title?.let { Text(it, color = Observatory.Star, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            n.text?.let { Text(it, color = Observatory.Dim, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis) }
        }
    }
}

private const val MAX = 8
