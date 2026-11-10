package dev.blaise.leonis.ui

import androidx.compose.runtime.DisposableEffect
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import dev.blaise.leonis.mochi.care.MochiNotificationListener
import android.Manifest
import android.app.NotificationManager
import android.app.AppOpsManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Process
import android.provider.Settings
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Button
import androidx.compose.material3.ExposedDropdownMenuBox
import androidx.compose.material3.ExposedDropdownMenuDefaults
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import dev.blaise.leonis.mochi.brain.BrainPrefs
import dev.blaise.leonis.mochi.brain.GeminiHttp
import dev.blaise.leonis.mochi.brain.GeminiProvider
import dev.blaise.leonis.mochi.brain.MochiGate
import dev.blaise.mochi.brain.GeminiError
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** The Phone tab's Brain section: the key, the model, a test, Mochi's screen switch and the job permissions. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BrainSection() {
    val context = LocalContext.current
    val prefs = remember { BrainPrefs(context) }
    val gate = remember { MochiGate(context) }
    val scope = rememberCoroutineScope()
    var key by remember { mutableStateOf(prefs.key ?: "") }
    var showKey by remember { mutableStateOf(false) }
    var model by remember { mutableStateOf(prefs.model) }
    var modelOpen by remember { mutableStateOf(false) }
    var testing by remember { mutableStateOf(false) }
    var testResult by remember { mutableStateOf<String?>(null) }
    var screenOn by remember { mutableStateOf(gate.enabled) }
    var tick by remember { mutableStateOf(0) }
    val askPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { tick++ }
    // Coming back from a Settings screen re-reads every row.
    val owner = LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val o = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_RESUME) tick++ }
        owner.lifecycle.addObserver(o); onDispose { owner.lifecycle.removeObserver(o) }
    }

    Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
    GlassCard(number = "02", title = "Mind") {
        Text("Mochi thinks with a model service through your own free key. Paste it once; it stays in the phone's keystore.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
        OutlinedTextField(
            value = key, onValueChange = { v -> key = v.filter { it in '!'..'~' }; prefs.setKey(key); testResult = null },
            label = { Text("Key") }, singleLine = true, modifier = Modifier.fillMaxWidth(),
            visualTransformation = if (showKey) VisualTransformation.None else PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password),
            trailingIcon = { TextButton(onClick = { showKey = !showKey }) { Text(if (showKey) "Hide" else "Show") } },
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
            TextButton(onClick = { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://aistudio.google.com/apikey"))) } }) { Text("Get a free key") }
            Button(enabled = key.isNotBlank() && !testing, onClick = {
                testing = true; testResult = null
                scope.launch {
                    testResult = withContext(Dispatchers.IO) {
                        try {
                            val p = GeminiProvider(prefs.model, GeminiHttp({ prefs.key }))
                            p.user("Say hello in five words.")
                            "Mochi says: " + p.call("You are Mochi, a calm cloud spirit. Answer in British English, warmly and briefly.", emptyList()).text
                        } catch (e: GeminiError) { GeminiProvider(prefs.model, GeminiHttp({ prefs.key })).errorText(e) } catch (e: Exception) { "Couldn't reach the service: ${e.message ?: e.javaClass.simpleName}" }
                    }
                    testing = false
                }
            }) { Text(if (testing) "Testing…" else "Test") }
        }
        testResult?.let { Text(it, color = Observatory.Star, style = MaterialTheme.typography.bodyMedium) }

        ExposedDropdownMenuBox(expanded = modelOpen, onExpandedChange = { modelOpen = it }) {
            OutlinedTextField(value = model, onValueChange = {}, readOnly = true, label = { Text("Model") }, modifier = Modifier.fillMaxWidth().menuAnchor(),
                trailingIcon = { ExposedDropdownMenuDefaults.TrailingIcon(expanded = modelOpen) })
            ExposedDropdownMenu(expanded = modelOpen, onDismissRequest = { modelOpen = false }) {
                BrainPrefs.MODELS.forEach { m -> DropdownMenuItem(text = { Text(m) }, onClick = { model = m; prefs.model = m; modelOpen = false; testResult = null }) }
            }
        }

        var voiceOut by remember { mutableStateOf(prefs.voiceOut) }
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Column(Modifier.weight(1f).padding(end = 12.dp)) {
                Text("Mochi speaks its answers", style = MaterialTheme.typography.titleSmall)
                Text("Reads each answer aloud in the sheet.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
            }
            Switch(checked = voiceOut, onCheckedChange = { voiceOut = it; prefs.voiceOut = it })
        }

        key(tick) {
            PermissionRow("Make Mochi your assistant", if (isAssistant(context)) "The swipe and a long Home press open Mochi." else "The corner swipe opens Mochi instead of Gemini.", isAssistant(context)) {
                runCatching { context.startActivity(Intent(Settings.ACTION_VOICE_INPUT_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            }
        }

        Text("Screen", style = MaterialTheme.typography.titleSmall)
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Column(Modifier.weight(1f).padding(end = 12.dp)) {
                Text("Let Mochi see and touch the screen", style = MaterialTheme.typography.titleSmall)
                Text(if (gate.serviceOn) "Mochi can read what is on screen, tap, type and swipe when you ask, and keeps out of the way of games." else "Also needs the Spectre accessibility service, on in Settings → Accessibility.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
            }
            Switch(checked = screenOn, onCheckedChange = {
                screenOn = it; gate.enabled = it
                if (it && !gate.serviceOn) runCatching { context.startActivity(Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) }
            })
        }

    }
    GlassCard(number = "03", title = "Permissions") {
        Text("Each one unlocks a job; Mochi asks for the missing one when a job needs it.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
        key(tick) {
            PermissionRow("Do Not Disturb", "Quiet hours, silent ringer", context.getSystemService(NotificationManager::class.java).isNotificationPolicyAccessGranted) {
                context.startActivity(Intent(Settings.ACTION_NOTIFICATION_POLICY_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PermissionRow("Brightness", "Modify system settings", Settings.System.canWrite(context)) {
                context.startActivity(Intent(Settings.ACTION_MANAGE_WRITE_SETTINGS, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PermissionRow("Screen time", "Usage access, for phone status", usageGranted(context)) {
                context.startActivity(Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PermissionRow("Notifications", "Sorting the shade, the morning count", MochiNotificationListener.granted(context)) {
                context.startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            }
            PermissionRow("Calendar", "Your first event in the morning check-in", context.checkSelfPermission(Manifest.permission.READ_CALENDAR) == PackageManager.PERMISSION_GRANTED) {
                askPermission.launch(Manifest.permission.READ_CALENDAR)
            }
            PermissionRow("Contacts", "Calls and messages by name", context.checkSelfPermission(Manifest.permission.READ_CONTACTS) == PackageManager.PERMISSION_GRANTED) {
                askPermission.launch(Manifest.permission.READ_CONTACTS)
            }
        }
    }
    }
}

@Composable
private fun PermissionRow(title: String, body: String, granted: Boolean, request: () -> Unit) {
    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
        Column(Modifier.weight(1f).padding(end = 12.dp)) {
            Text(title, style = MaterialTheme.typography.bodyLarge)
            Text(body, color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
        }
        if (granted) Text("Allowed", color = Observatory.Safe, style = MaterialTheme.typography.labelLarge)
        else TextButton(onClick = { runCatching { request() } }) { Text("Allow") }
    }
}

private fun usageGranted(context: Context): Boolean {
    val ops = context.getSystemService(AppOpsManager::class.java)
    val mode = ops.unsafeCheckOpNoThrow(AppOpsManager.OPSTR_GET_USAGE_STATS, Process.myUid(), context.packageName)
    return mode == AppOpsManager.MODE_ALLOWED
}
