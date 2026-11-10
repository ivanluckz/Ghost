package dev.blaise.leonis.ui

import androidx.compose.runtime.collectAsState
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import kotlinx.coroutines.delay
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.compose.currentStateAsState
import dev.blaise.leonis.mochi.LiveMochi
import dev.blaise.leonis.mochi.SkyState
import dev.blaise.leonis.mochi.sheet.MochiSheetActivity
import dev.blaise.mochi.Mood
import dev.blaise.mochi.MoodAnimator
import java.util.Locale

/** The Mochi tab: the live Mochi on its sky, mood chips for checking the moods, and a caption. */
@Composable
fun MochiTab() {
    val context = LocalContext.current
    var mood by remember { mutableStateOf(Mood.IDLE) }
    val look = remember { SkyState.look(context) }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(top = 20.dp, bottom = TabBarClearance), verticalArrangement = Arrangement.spacedBy(14.dp)) {
        Column(Modifier.padding(horizontal = 4.dp)) {
            Text("${look.season.name} · ${look.band.name}".uppercase(Locale.UK), style = Type.label)
            Text("Mochi", style = Type.display)
        }
        LiveMochi(
            look, mood,
            Modifier.fillMaxWidth().aspectRatio(1f).clip(RoundedCornerShape(32.dp)),
            sky = true, stretchy = true, description = "Mochi. Tap to say hello, rub to pet.",
        )
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Button(onClick = { context.startActivity(MochiSheetActivity.intent(context)) }, modifier = Modifier.weight(1f).height(52.dp)) { Text("Ask Mochi") }
            val voiceOn by dev.blaise.leonis.mochi.voice.VoiceControl.activeFlow.collectAsState()
            androidx.compose.material3.OutlinedButton(onClick = { dev.blaise.leonis.mochi.MochiService.voiceControl(context, on = !voiceOn) }, modifier = Modifier.weight(1f).height(52.dp)) { Text(if (voiceOn) "Stop voice control" else "Voice control") }
        }
        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(Mood.values().toList()) { m ->
                FilterChip(selected = mood == m, onClick = { mood = m }, label = { Text(label(m)) })
            }
        }
        Text("Tap Mochi to say hello, rub it to pet it, tilt the phone to move the light. Voice control lets you work the phone by talking: \"open WhatsApp\", \"scroll down\", \"tap Send\", \"show numbers\".", color = Observatory.Dim, style = MaterialTheme.typography.bodyMedium)
    }
}

private fun label(m: Mood): String = when (m) {
    Mood.IDLE -> "Idle"; Mood.LISTENING -> "Listening"; Mood.THINKING -> "Thinking"; Mood.DONE -> "Done"
    Mood.WORRIED -> "Worried"; Mood.SLEEPY -> "Sleepy"; Mood.DRIVING -> "Driving"
}
