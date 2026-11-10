package dev.blaise.leonis.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AssistChip
import androidx.compose.material3.AssistChipDefaults
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import dev.blaise.leonis.remote.Approval
import dev.blaise.leonis.remote.ChatItem
import dev.blaise.leonis.remote.ErrorKind
import dev.blaise.leonis.remote.ItemStatus
import dev.blaise.leonis.remote.Mode
import dev.blaise.leonis.remote.RemoteSession
import dev.blaise.leonis.remote.State

/**
 * The chat: a conversation picker (from `sync`), the messages, pending approvals, a composer with
 * the PLAN/ASK chip (no AUTO) and the PRIVATE/PUBLIC chip (default PRIVATE, remembered per
 * conversation).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ChatScreen(state: State, vm: RemoteViewModel) {
    var draft by rememberSaveable { mutableStateOf("") }
    var picker by remember { mutableStateOf(false) }
    val shown = state.items.filter { it.conversationId == state.current }
    val newChatPending = state.current == null &&
        shown.any { it.status == ItemStatus.SENT_WAITING || it.status == ItemStatus.WORKING }
    val listState = rememberLazyListState()
    val rows = shown.size + state.approvals.size
    LaunchedEffect(rows) { if (rows > 0) listState.animateScrollToItem(rows - 1) }

    Column(Modifier.fillMaxSize()) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            Box {
                val title = state.current?.let { id -> state.conversations.firstOrNull { it.id == id }?.title ?: "Untitled chat" } ?: "New chat"
                TextButton(onClick = { picker = true }) { Text("$title ▾", maxLines = 1) }
                DropdownMenu(expanded = picker, onDismissRequest = { picker = false }) {
                    DropdownMenuItem(text = { Text("New chat") }, onClick = { picker = false; vm.select(null) })
                    for (c in state.conversations) {
                        DropdownMenuItem(
                            text = { Text((c.title ?: "Untitled chat") + if (c.origin.name == "PHONE") " · phone" else "", maxLines = 1) },
                            onClick = { picker = false; vm.select(c.id) },
                        )
                    }
                }
            }
            Spacer(Modifier.weight(1f))
            TextButton(onClick = { vm.sync() }) { Text("Sync") }
        }

        if (state.maybeUnpaired) Banner("unpaired on the desktop? No answer to the last ${state.unansweredSyncs} syncs.", "Sync") { vm.sync() }
        state.notice?.let { Banner(it, "OK") { vm.dismissNotice() } }

        LazyColumn(
            state = listState,
            modifier = Modifier.weight(1f).fillMaxWidth().padding(horizontal = 12.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            if (shown.isEmpty() && state.approvals.isEmpty()) {
                item { Text("Ask Spectre something. Answers, approvals and alerts come here.", color = Observatory.Dim, modifier = Modifier.padding(top = 24.dp)) }
            }
            items(shown, key = { it.requestId }) { ItemView(it, vm) }
            items(state.approvals, key = { it.tag }) { a: Approval ->
                ApprovalCard(
                    a,
                    onAllow = { vm.approve(a.requestId, a.callId) },
                    onDeny = { vm.deny(a.requestId, a.callId) },
                    onBack = { vm.disarm(a.requestId, a.callId) },
                )
            }
        }

        val mode = RemoteSession.modeFor(state, state.current)
        val isPrivate = RemoteSession.privateFor(state, state.current)
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            AssistChip(
                onClick = { vm.setMode(if (mode == Mode.PLAN) Mode.ASK else Mode.PLAN) },
                label = { Text(if (mode == Mode.PLAN) "PLAN" else "ASK") },
            )
            AssistChip(
                onClick = { vm.setPrivate(!isPrivate) },
                label = { Text(if (isPrivate) "PRIVATE" else "PUBLIC") },
                colors = AssistChipDefaults.assistChipColors(labelColor = if (isPrivate) Observatory.Safe else Observatory.Gold),
            )
        }
        Row(Modifier.fillMaxWidth().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = draft,
                onValueChange = { draft = it.take(RemoteSession.MAX_TEXT) },
                placeholder = { Text(if (newChatPending) "waiting for the first answer…" else "Message Spectre") },
                maxLines = 4,
                modifier = Modifier.weight(1f),
            )
            Button(
                onClick = { vm.send(draft); draft = "" },
                enabled = draft.isNotBlank() && !newChatPending,
                modifier = Modifier.padding(start = 8.dp),
            ) { Text("Send") }
        }
    }
}

@Composable
private fun Banner(text: String, action: String, onAction: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp)
            .background(Observatory.Panel, RoundedCornerShape(8.dp)).padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(text, color = Observatory.Gold, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
        TextButton(onClick = onAction) { Text(action) }
    }
}

@Composable
private fun ItemView(item: ChatItem, vm: RemoteViewModel) {
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
            Text(
                item.text.ifEmpty { "(sent earlier)" },
                modifier = Modifier.widthIn(max = 300.dp).background(Observatory.PanelHigh, RoundedCornerShape(12.dp)).padding(10.dp),
            )
        }
        val privacy = if (item.isPrivate) "private" else "public"
        when (item.status) {
            ItemStatus.SENT_WAITING, ItemStatus.WORKING -> Row(verticalAlignment = Alignment.CenterVertically) {
                val what = when {
                    item.cancelling -> "cancelling…"
                    item.status == ItemStatus.WORKING -> if (item.tools > 0) "working… (${item.tools} tools)" else "working…"
                    else -> "sent · waiting"
                }
                Text("$what · $privacy", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall, modifier = Modifier.weight(1f))
                if (!item.cancelling) TextButton(onClick = { vm.cancel(item.requestId) }) { Text("Stop") }
            }
            ItemStatus.ANSWERED -> {
                Text(
                    item.answer ?: "",
                    modifier = Modifier.fillMaxWidth().background(Observatory.Panel, RoundedCornerShape(12.dp)).padding(10.dp),
                )
                val meta = listOfNotNull(
                    item.answerMode?.name, privacy, item.models.joinToString(", ").ifEmpty { null }, item.stopped?.let { "stopped: $it" },
                ).joinToString(" · ")
                Text(meta, color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
            }
            ItemStatus.ERROR -> {
                Text(item.errorText ?: "failed", color = if (item.errorKind == ErrorKind.PRIVACY) Observatory.Gold else Observatory.Danger)
                if (item.offerPublic) {
                    Button(onClick = { vm.sendAsPublic(item.requestId) }) { Text("Send as PUBLIC", fontWeight = FontWeight.Bold) }
                }
            }
            ItemStatus.NOT_SENT -> Row(verticalAlignment = Alignment.CenterVertically) {
                Text(item.errorText ?: "not sent", color = Observatory.Danger, modifier = Modifier.weight(1f))
                TextButton(onClick = { vm.retry(item.requestId) }) { Text("Retry") }
            }
        }
    }
}
