package dev.blaise.leonis.ui

import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.blaise.leonis.remote.Base32
import dev.blaise.leonis.remote.Pairing
import dev.blaise.leonis.remote.Phase
import dev.blaise.leonis.remote.State

private const val BOXES = Pairing.GROUPS
private const val PER_BOX = Pairing.GROUP_CHARS

/** Upper-case, separators dropped, O→0 and I/L→1, alphabet chars only (no prefix stripping). */
private fun clean(v: String): String =
    v.uppercase().replace('O', '0').replace('I', '1').replace('L', '1').filter { it in Base32.ALPHABET }

private fun split(code: String): List<String> = List(BOXES) { i -> code.drop(i * PER_BOX).take(PER_BOX) }

/**
 * Pairing: the code in 14 boxes of 4 next to the fixed `LNS1` label, Paste (which strips the
 * prefix, and also takes a whole `leonis://pair` link), and an Advanced server field (https only).
 * After Connect it shows "Waiting for the desktop to allow…" until `welcome`.
 */
@Composable
fun PairScreen(
    state: State,
    initialCode: String?,
    initialServer: String?,
    onPair: (codeKey: ByteArray, server: String) -> Unit,
    onCancel: () -> Unit,
    onForget: () -> Unit,
) {
    var boxes by remember { mutableStateOf(split(Pairing.normalize(initialCode ?: ""))) }
    var server by remember { mutableStateOf(initialServer ?: state.server) }
    var advanced by remember { mutableStateOf(initialServer != null && initialServer != Pairing.DEFAULT_SERVER) }
    var error by remember { mutableStateOf<String?>(null) }
    val focus = remember { List(BOXES) { FocusRequester() } }
    val clipboard = LocalClipboardManager.current

    fun fill(text: String, from: Int) {
        val chars = clean(text)
        val list = boxes.toMutableList()
        var at = from
        var rest = chars
        while (rest.isNotEmpty() && at < BOXES) {
            list[at] = rest.take(PER_BOX)
            rest = rest.drop(PER_BOX)
            at++
        }
        boxes = list
        error = null
    }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).padding(top = 20.dp, bottom = TabBarClearance), verticalArrangement = Arrangement.spacedBy(16.dp)) {
    Column(Modifier.padding(horizontal = 4.dp, vertical = 6.dp)) {
        Text("LINK", style = Type.label)
        Text("Pair with your laptop", style = Type.display)
    }
    Column(
        modifier = Modifier.glass(padding = 14.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        SectionLabel("01", "Pairing code")

        when (state.phase) {
            Phase.PAIRED -> {
                Text("This phone is already paired with the desktop.")
                OutlinedButton(onClick = onForget) { Text("Forget this pairing") }
                return@Column
            }
            Phase.PAIRING -> {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    CircularProgressIndicator(modifier = Modifier.size(22.dp), strokeWidth = 2.dp)
                    Text("Waiting for the desktop to allow…")
                }
                Text("Allow it in the Sky or with `leonis phone accept`.", color = Observatory.Dim, style = MaterialTheme.typography.bodySmall)
                OutlinedButton(onClick = onCancel) { Text("Cancel") }
                return@Column
            }
            Phase.REJECTED, Phase.EXPIRED -> {
                Text(state.notice ?: "Pairing ended", color = Observatory.Danger)
                OutlinedButton(onClick = onCancel) { Text("Start again") }
                return@Column
            }
            Phase.UNPAIRED -> Unit
        }

        Text("Type the code shown on the desktop, or open the QR with the camera.", color = Observatory.Star.copy(alpha = 0.72f))
        Row(verticalAlignment = Alignment.Top) {
            Text(
                Pairing.LABEL, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = 18.sp,
                color = Observatory.Gold, modifier = Modifier.padding(top = 10.dp, end = 10.dp),
            )
            Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                for (row in 0 until (BOXES + 3) / 4) {
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        for (col in 0 until minOf(4, BOXES - row * 4)) {
                            val i = row * 4 + col
                            BasicTextField(
                                value = boxes[i],
                                onValueChange = { v ->
                                    val c = clean(v)
                                    if (c.length > PER_BOX) {
                                        fill(c, i)
                                    } else {
                                        boxes = boxes.toMutableList().also { it[i] = c }
                                        error = null
                                        if (c.length == PER_BOX && i < BOXES - 1) focus[i + 1].requestFocus()
                                    }
                                },
                                singleLine = true,
                                textStyle = TextStyle(
                                    color = Observatory.Star, fontFamily = FontFamily.Monospace, fontSize = 16.sp, textAlign = TextAlign.Center,
                                ),
                                cursorBrush = SolidColor(Observatory.Gold),
                                keyboardOptions = KeyboardOptions(
                                    capitalization = KeyboardCapitalization.Characters,
                                    keyboardType = KeyboardType.Ascii,
                                    imeAction = if (i < BOXES - 1) ImeAction.Next else ImeAction.Done,
                                ),
                                modifier = Modifier
                                    .width(58.dp)   // four boxes + the label fit a 360 dp screen inside the glass
                                    .focusRequester(focus[i])
                                    .border(1.dp, if (boxes[i].length == PER_BOX) Observatory.Gold else Observatory.Dim, RoundedCornerShape(6.dp))
                                    .padding(vertical = 10.dp, horizontal = 4.dp),
                            )
                        }
                    }
                }
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton(onClick = {
                val text = clipboard.getText()?.text?.trim() ?: ""
                if (text.startsWith("leonis:", ignoreCase = true)) {
                    when (val r = Pairing.parsePairingUri(text)) {
                        is Pairing.UriResult.Ok -> {
                            boxes = split(r.compact)
                            server = r.server
                            advanced = r.server != Pairing.DEFAULT_SERVER
                            error = null
                        }
                        is Pairing.UriResult.Bad -> error = r.error
                    }
                } else {
                    boxes = List(BOXES) { "" }
                    fill(Pairing.normalize(text), 0)
                }
            }) { Text("Paste") }
            TextButton(onClick = { boxes = List(BOXES) { "" }; error = null; focus[0].requestFocus() }) { Text("Clear") }
        }

        TextButton(onClick = { advanced = !advanced }) { Text(if (advanced) "Hide advanced" else "Advanced") }
        val serverOk = Pairing.isHttpsServer(server.trim())
        if (advanced) {
            OutlinedTextField(
                value = server,
                onValueChange = { server = it },
                label = { Text("Relay server") },
                singleLine = true,
                isError = !serverOk,
                supportingText = { Text(if (serverOk) "Default ${Pairing.DEFAULT_SERVER}" else "the relay server must be an https:// URL") },
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri),
                modifier = Modifier.fillMaxWidth(),
            )
        }

        error?.let { Text(it, color = Observatory.Danger) }
        state.notice?.let { Text(it, color = Observatory.Gold) }

        Spacer(Modifier.height(4.dp))
        Button(
            onClick = {
                val s = server.trim()
                when (val r = Pairing.parseCode(boxes.joinToString(""))) {
                    is Pairing.CodeResult.Bad -> error = "check the code: ${r.error}"
                    is Pairing.CodeResult.Ok ->
                        if (!Pairing.isHttpsServer(s)) error = "the relay server must be an https:// URL" else onPair(r.codeKey, s)
                }
            },
            modifier = Modifier.fillMaxWidth(),
        ) { Text("Connect") }
    }
    }
}
