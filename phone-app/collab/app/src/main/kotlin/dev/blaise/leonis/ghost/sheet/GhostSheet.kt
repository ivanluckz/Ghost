package dev.blaise.leonis.ghost.sheet

import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.layout.fillMaxSize
import kotlinx.coroutines.launch
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.border
import android.Manifest
import android.content.pm.PackageManager
import android.view.HapticFeedbackConstants
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.slideInVertically
import androidx.compose.animation.slideOutVertically
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AssistChip
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.blaise.leonis.MainActivity
import dev.blaise.leonis.ghost.LiveGhost
import dev.blaise.leonis.ghost.GhostService
import dev.blaise.leonis.ghost.brain.HandOff
import dev.blaise.leonis.ghost.SkyState
import dev.blaise.leonis.ghost.brain.BrainPrefs
import dev.blaise.leonis.ghost.reducedMotion
import dev.blaise.leonis.ui.Observatory
import dev.blaise.ghost.Mood
import dev.blaise.ghost.motion.TalkMode

/**
 * The conversation with Ghost, as a frosted bottom sheet (Plan 4): a live Ghost that listens, talks
 * and works in the header, messages that arrive from their side, a soft shimmer while Ghost thinks,
 * the "Shall I?" card, chips, and the composer. The mic: hold to say one thing, tap for talk mode
 * (hands-free back and forth until "bye", silence, a tap or Stop).
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun GhostSheet(vm: Conversation, onDismiss: () -> Unit) {
    val context = LocalContext.current
    val view = LocalView.current
    val state by vm.state.collectAsStateWithLifecycle()
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)
    var text by remember { mutableStateOf("") }
    val look = remember { SkyState.look(context) }
    val listState = rememberLazyListState()
    val brainPrefs = remember { BrainPrefs(context) }
    val voiceOut = remember { VoiceOut(context) { brainPrefs.voiceOut } }
    var level by remember { mutableFloatStateOf(0f) }
    var micError by remember { mutableStateOf<String?>(null) }
    val talk = remember { TalkMode() }
    var talking by remember { mutableStateOf(false) }   // mirrors talk.state != OFF for the UI
    val voiceInRef = remember { arrayOfNulls<VoiceIn>(1) }
    /** Every way out of talk mode goes through here: mic, speech, listening flag and level all stop. */
    fun endTalk(why: String? = null) {
        talk.on(TalkMode.Event.Stop); talking = false
        voiceOut.onDone = null; voiceInRef[0]?.stop(); voiceOut.stop()
        vm.setListening(false); level = 0f
        why?.let { micError = it }
    }

    val voiceIn = remember {
        VoiceIn(
            context,
            onLevel = { level = it },
            onPartial = { text = it },
            onFinal = { heard ->
                vm.setListening(false); level = 0f
                if (talking && VOICE_PHRASE.containsMatchIn(heard)) {
                    // "voice control" in talk mode hands over to voice control over the whole phone.
                    endTalk(); text = ""
                    val off = Regex("(?i)\\b(stop|off|end|turn off|disable)\\b").containsMatchIn(heard)
                    GhostService.voiceControl(context, on = !off); onDismiss()
                } else if (talking) {
                    when (talk.on(TalkMode.Event.Heard(heard))) {
                        TalkMode.Action.SEND -> { text = ""; vm.send(heard) }
                        TalkMode.Action.END -> { text = ""; endTalk("Talk mode ended. Bye for now.") }
                        else -> {}
                    }
                } else if (heard.isNotBlank()) { text = ""; vm.send(heard) }
            },
            onError = { if (talking) endTalk("Talk mode ended: ${it.replaceFirstChar { c -> c.lowercase() }}") else { micError = it; vm.setListening(false); level = 0f } },
            onSilence = { if (talking) endTalk("Talk mode ended: I didn't hear anything.") else { micError = "I didn't catch that. Hold and try again."; vm.setListening(false); level = 0f } },
        ).also { voiceInRef[0] = it }
    }
    val askMic = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }

    // Leaving the sheet (screen off, Home) ends talk mode: it never listens unseen.
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val o = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_STOP && (talking || vm.state.value.listening)) endTalk() }
        owner.lifecycle.addObserver(o)
        onDispose { owner.lifecycle.removeObserver(o); if (talking || vm.state.value.listening) endTalk(); voiceIn.stop(); voiceOut.shutdown() }
    }

    val firstCount = remember { state.items.size }   // what was already there is neither spoken nor animated again
    // A new answer: speak it (always in talk mode), then listen again in talk mode.
    LaunchedEffect(state.items.size) {
        if (state.items.size <= firstCount && !talking) return@LaunchedEffect
        val last = state.items.lastOrNull() as? Item.Ghost ?: return@LaunchedEffect
        if (talking && talk.on(TalkMode.Event.Answer(last.text)) == TalkMode.Action.SPEAK) {
            voiceOut.onDone = {
                if (talking && talk.on(TalkMode.Event.Spoke) == TalkMode.Action.LISTEN) { vm.setListening(true); voiceIn.start() }
                else if (talking) endTalk("Talk mode ended.")
            }
            if (!voiceOut.speak(last.text, force = true)) voiceOut.onDone?.invoke()
        } else voiceOut.speak(last.text)
    }
    // A "Shall I?" needs a tap, so talk mode stops there; the card arrives with a tick.
    LaunchedEffect(state.pending) {
        if (state.pending != null) { view.performHapticFeedback(HapticFeedbackConstants.CONFIRM); if (talking) endTalk() }
    }
    LaunchedEffect(state.mood) { if (state.mood == Mood.DONE) view.performHapticFeedback(HapticFeedbackConstants.CONFIRM) }
    // A turn that ended without a spoken answer (a list, an error) ends talk mode instead of hanging.
    LaunchedEffect(state.running) {
        if (state.running || !talking) return@LaunchedEffect
        kotlinx.coroutines.delay(400)
        if (talking && talk.state == TalkMode.State.THINKING) endTalk("Talk mode ended.")
    }
    val reduced = remember { reducedMotion() }
    LaunchedEffect(state.items.size, state.pending, state.running) {
        if (state.items.isEmpty()) return@LaunchedEffect
        val last = listState.layoutInfo.totalItemsCount.coerceAtLeast(1) - 1
        if (reduced) listState.scrollToItem(last) else listState.animateScrollToItem(last)
    }
    // Items that have already arrived (by identity), so scrolling back or a New chat never replays a spring.
    val arrived = remember { java.util.Collections.newSetFromMap(java.util.IdentityHashMap<Item, Boolean>()).apply { addAll(state.items) } }
    val ghostMood = if (state.listening) Mood.LISTENING else state.mood

    FloatingPanel(reduced = reduced, onDismiss = { if (talking || state.listening) endTalk(); onDismiss() }) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                LiveGhost(
                    look, ghostMood, Modifier.size(60.dp),
                    talk = { voiceOut.mouth.value }, level = { level },
                    // Eyes on the composer while you type.
                    lookAt = if (text.isNotEmpty() && !state.listening) Offset(0.35f, 0.95f) else null,
                    description = "Ghost, " + statusLine(state, talking),
                )
                Column(Modifier.weight(1f)) {
                    Text("Ghost", style = MaterialTheme.typography.titleMedium, color = Observatory.Star, fontWeight = FontWeight.SemiBold, maxLines = 1)
                    Text(statusLine(state, talking), style = MaterialTheme.typography.bodySmall, color = if (talking) Observatory.Gold else Observatory.Dim, maxLines = 1)
                }
                if (state.running || talking) TextButton(onClick = { vm.stop(); if (talking || state.listening) endTalk() }, contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp)) { Text("Stop", color = Observatory.Danger) }
                else {
                    TextButton(onClick = { HandOff.handToGemini(context, lastUserText(state).ifBlank { text }) }, contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp)) { Text("Gemini ↗", color = Observatory.Gold, maxLines = 1) }
                    TextButton(onClick = vm::newChat, contentPadding = androidx.compose.foundation.layout.PaddingValues(horizontal = 10.dp)) { Text("New", maxLines = 1) }
                }
            }

            LazyColumn(state = listState, modifier = Modifier.fillMaxWidth().heightIn(min = 80.dp, max = 340.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (state.items.isEmpty()) item {
                    Text("Ask me anything about your phone, or tell me what to do: open an app, turn the torch on, quiet the phone for an hour, read what is on the screen. Tap the mic to just talk.", color = Observatory.Dim, style = MaterialTheme.typography.bodyMedium)
                }
                itemsIndexed(state.items) { _, it ->
                    val fresh = !reduced && arrived.add(it)
                    Appear(enabled = fresh, fromEnd = it is Item.User) {
                        ItemView(it, onOpenSettings = { context.startActivity(android.content.Intent(context, MainActivity::class.java).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK).putExtra(MainActivity.EXTRA_TAB, MainActivity.TAB_PHONE)) }, onHandOff = { vm.askBigGemini(lastUserText(state)) })
                    }
                }
                if (state.running && state.pending == null) item { Thinking(reduced) }
            }

            AnimatedVisibility(
                visible = state.pending != null,
                enter = if (reduced) fadeIn() else slideInVertically(spring(dampingRatio = 0.8f, stiffness = Spring.StiffnessMediumLow)) { it / 2 } + fadeIn(),
                exit = if (reduced) fadeOut() else slideOutVertically(tween(160)) { it / 3 } + fadeOut(tween(160)),
            ) {
                val p = state.pending
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Observatory.Panel).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    when (p) {
                        is Pending.Approve -> {
                            Text("Shall I?", style = MaterialTheme.typography.titleSmall, color = Observatory.Gold)
                            Text(p.action, color = Observatory.Star)
                            if (p.details.isNotBlank()) Text(p.details, color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                Button(onClick = { view.performHapticFeedback(HapticFeedbackConstants.CONFIRM); vm.approve(true) }) { Text("Yes, go ahead") }
                                TextButton(onClick = { vm.approve(false) }) { Text("No") }
                            }
                        }
                        is Pending.Ask -> {
                            var reply by remember(p) { mutableStateOf("") }
                            Text(p.question, color = Observatory.Star)
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                OutlinedTextField(value = reply, onValueChange = { reply = it }, singleLine = true, modifier = Modifier.weight(1f))
                                Button(onClick = { vm.answer(reply) }) { Text("Answer") }
                            }
                        }
                        null -> {}
                    }
                }
            }

            if (!state.running && state.pending == null && !talking) LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                items(CHIPS) { (label, prompt) -> AssistChip(onClick = { when (prompt) { PROMPT_VOICE -> { GhostService.voiceControl(context, on = true); onDismiss() }; GhostSheetActivity.PROMPT_SCREEN -> vm.askAboutScreen(); GhostSheetActivity.PROMPT_NOTES -> vm.showNotes(); else -> vm.send(prompt) } }, label = { Text(label) }) }
            }

            micError?.let { Text(it, color = Observatory.Dim, style = MaterialTheme.typography.bodySmall) }
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedTextField(value = text, onValueChange = { text = it }, placeholder = { Text(if (state.listening) "Listening…" else "Ask Ghost…") }, singleLine = true, modifier = Modifier.weight(1f), enabled = !state.running || state.pending == null)
                // Tap: talk mode (or end it). Hold: say one thing, released to send.
                val listeningNow = state.listening && !reduced
                Box(
                    // The level is read in the layer only: the mic breathes without recomposing the sheet.
                    Modifier.size(52.dp).graphicsLayer { val k = if (listeningNow) 1f + level * 0.18f else 1f; scaleX = k; scaleY = k }
                        .clip(RoundedCornerShape(26.dp)).background(if (state.listening || talking) Observatory.Gold else Observatory.Panel)
                        .semantics { contentDescription = if (talking) "End talk mode" else "Microphone: tap to talk, hold to say one thing" }
                        .pointerInput(state.running, talking) {
                            detectTapGestures(onPress = {
                                if (talking) { endTalk("Talk mode ended."); return@detectTapGestures }
                                if (state.running) return@detectTapGestures
                                if (context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) { askMic.launch(Manifest.permission.RECORD_AUDIO); return@detectTapGestures }
                                micError = null; view.performHapticFeedback(HapticFeedbackConstants.VIRTUAL_KEY)
                                vm.setListening(true); voiceIn.start()
                                val t0 = System.currentTimeMillis()
                                tryAwaitRelease()
                                // A tap: keep listening, hands-free (only if the recogniser really started).
                                if (System.currentTimeMillis() - t0 < TAP_MS) { if (vm.state.value.listening) { talk.on(TalkMode.Event.Start); talking = true } }
                                else voiceIn.finish()
                            })
                        },
                    contentAlignment = Alignment.Center,
                ) { Text(if (talking) "■" else "🎙", color = if (state.listening || talking) Observatory.Night else Observatory.Star) }
                Button(enabled = text.isNotBlank() && !state.running, onClick = { view.performHapticFeedback(HapticFeedbackConstants.CONFIRM); vm.send(text); text = "" }) { Text("Send") }
            }
            Spacer(Modifier.height(4.dp))
    }
}

/**
 * The floating panel (Plan 6): a translucent rounded card that rises from the bottom over the blurred
 * app (the activity window carries the blur). Tap outside to close; drag its handle down to flick it
 * away. Reduced motion: it just appears.
 */
@Composable
private fun FloatingPanel(reduced: Boolean, onDismiss: () -> Unit, content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit) {
    val appear = remember { androidx.compose.animation.core.Animatable(if (reduced) 1f else 0f) }
    LaunchedEffect(Unit) { if (!reduced) appear.animateTo(1f, spring(dampingRatio = 0.82f, stiffness = Spring.StiffnessMediumLow)) }
    val drag = remember { androidx.compose.animation.core.Animatable(0f) }
    val scope = androidx.compose.runtime.rememberCoroutineScope()
    Box(Modifier.fillMaxSize()) {
        // The dimmed, blurred app behind: a tap out here closes the panel.
        Box(Modifier.fillMaxSize().pointerInput(Unit) { detectTapGestures { onDismiss() } })
        Column(
            Modifier.align(Alignment.BottomCenter)
                .padding(horizontal = 10.dp)
                .navigationBarsPadding().imePadding().padding(bottom = 12.dp)
                .graphicsLayer {
                    val a = appear.value
                    alpha = a
                    translationY = (1f - a) * size.height * 0.45f + drag.value
                    val sc = 0.92f + 0.08f * a
                    scaleX = sc; scaleY = sc
                    transformOrigin = androidx.compose.ui.graphics.TransformOrigin(0.5f, 1f)
                }
                .clip(RoundedCornerShape(30.dp))
                .background(Observatory.Night.copy(alpha = 0.82f))
                .border(1.dp, Color.White.copy(alpha = 0.09f), RoundedCornerShape(30.dp))
                .drawBehind { drawLine(Brush.horizontalGradient(listOf(Color.Transparent, Color.White.copy(alpha = 0.18f), Color.Transparent)), Offset(size.width * 0.2f, 0f), Offset(size.width * 0.8f, 0f), strokeWidth = 2f) }
                .padding(horizontal = 16.dp).padding(top = 8.dp, bottom = 14.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Box(
                Modifier.align(Alignment.CenterHorizontally).padding(bottom = 2.dp)
                    .width(40.dp).height(5.dp).clip(RoundedCornerShape(3.dp)).background(Observatory.Dim.copy(alpha = 0.55f))
                    .pointerInput(Unit) {
                        detectVerticalDragGestures(
                            onVerticalDrag = { _, dy -> scope.launch { drag.snapTo((drag.value + dy).coerceAtLeast(0f)) } },
                            onDragEnd = { if (drag.value > 140f) onDismiss() else scope.launch { drag.animateTo(0f, spring(dampingRatio = 0.8f)) } },
                        )
                    },
            )
            content()
        }
    }
}

private const val TAP_MS = 350L
private const val PROMPT_VOICE = "@voice"
private val VOICE_PHRASE = Regex("(?i)\\bvoice control\\b")

private fun statusLine(state: SheetState, talking: Boolean): String = when {
    state.listening && talking -> "Talk mode · listening"
    state.listening -> "Listening…"
    state.running && state.pending != null -> "Waiting for you"
    state.running -> "Thinking…"
    talking -> "Talk mode"
    else -> "Here with you"
}

/** A message arriving from its side: Ghost's from the left, yours from the right (anchored to where it came from). */
@Composable
private fun Appear(enabled: Boolean, fromEnd: Boolean, content: @Composable () -> Unit) {
    val k = remember { Animatable(if (enabled) 0f else 1f) }
    LaunchedEffect(Unit) { if (enabled) k.animateTo(1f, spring(dampingRatio = 0.82f, stiffness = Spring.StiffnessMediumLow)) }
    Box(Modifier.graphicsLayer {
        val v = k.value
        alpha = v.coerceIn(0f, 1f)
        translationY = (1f - v) * 24.dp.toPx()
        scaleX = 0.94f + 0.06f * v; scaleY = scaleX
        transformOrigin = TransformOrigin(if (fromEnd) 1f else 0f, 0f)
    }) { content() }
}

/** Ghost thinking: a soft shimmer across a short bubble, not a spinner. */
@Composable
private fun Thinking(reduced: Boolean) {
    val shift = if (reduced) 0.5f else rememberInfiniteTransition(label = "think").animateFloat(0f, 1f, infiniteRepeatable(tween(1400, easing = LinearEasing), RepeatMode.Restart), label = "x").value
    Box(
        Modifier.clip(RoundedCornerShape(16.dp)).background(Observatory.Panel)
            .drawBehind {
                val w = size.width
                drawRect(Brush.linearGradient(listOf(Color.Transparent, Observatory.Gold.copy(alpha = 0.16f), Color.Transparent), start = Offset(w * (shift * 2f - 1f), 0f), end = Offset(w * (shift * 2f - 0.4f), size.height)))
            }
            .padding(horizontal = 14.dp, vertical = 10.dp)
            .semantics { contentDescription = "Ghost is thinking" },
    ) { Text("Thinking it over…", color = Observatory.Dim, style = MaterialTheme.typography.bodyMedium) }
}

private fun lastUserText(state: SheetState): String = (state.items.lastOrNull { it is Item.User } as? Item.User)?.text ?: ""

@Composable
private fun ItemView(it: Item, onOpenSettings: () -> Unit, onHandOff: () -> Unit) {
    when (it) {
        is Item.User -> Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.CenterEnd) {
            Text(it.text, color = Observatory.Night, modifier = Modifier.clip(RoundedCornerShape(16.dp)).background(Observatory.Gold).padding(horizontal = 12.dp, vertical = 8.dp))
        }
        is Item.Ghost -> Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(Observatory.Panel).padding(horizontal = 12.dp, vertical = 8.dp)) {
            Text(it.text, color = Observatory.Star)
            if (it.relayed) Text("Asked the big Gemini", color = Observatory.Dim, style = MaterialTheme.typography.labelSmall)
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (it.needsKey) TextButton(onClick = onOpenSettings) { Text("Open Ghost's settings") }
                if (it.offerHandOff) TextButton(onClick = onHandOff) { Text("Ask the big Gemini instead") }
            }
        }
        is Item.Notes -> NotesView()
        is Item.Step -> Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(when (it.ok) { null -> "·"; true -> "✓"; false -> "✗" }, color = when (it.ok) { null -> Observatory.Dim; true -> Observatory.Safe; false -> Observatory.Danger })
            Text(it.label, color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
        }
    }
}

private val CHIPS = listOf(
    "What's on my screen?" to GhostSheetActivity.PROMPT_SCREEN,
    "Voice control" to PROMPT_VOICE,
    "Notifications" to GhostSheetActivity.PROMPT_NOTES,
    "Torch" to "Turn the torch on.",
    "Quiet for an hour" to "Turn Do Not Disturb on for 60 minutes.",
    "Phone status" to "How is the phone doing? Battery, storage and screen time.",
)
