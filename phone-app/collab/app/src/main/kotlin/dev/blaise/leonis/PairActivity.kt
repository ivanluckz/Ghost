package dev.blaise.leonis

import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.material3.Surface
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.blaise.leonis.remote.Phase
import dev.blaise.leonis.ui.LeonisTheme
import dev.blaise.leonis.ui.Observatory
import dev.blaise.leonis.ui.PairScreen
import dev.blaise.leonis.ui.RemoteViewModel

/**
 * Opened by `leonis://pair?c=<code>&s=<server>` (the camera app reading the window's QR): fills in
 * the code and server; nothing is sent until Connect. Once paired it hands over to MainActivity.
 */
class PairActivity : ComponentActivity() {
    private lateinit var vm: RemoteViewModel

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        vm = ViewModelProvider(this)[RemoteViewModel::class.java]
        val data = intent?.data
        val code = data?.getQueryParameter("c")
        val server = data?.getQueryParameter("s")
        setContent {
            LeonisTheme {
                Surface(modifier = Modifier.fillMaxSize(), color = Observatory.Night) {
                    val state by vm.state.collectAsStateWithLifecycle()
                    val startedUnpaired = remember { vm.state.value.phase != Phase.PAIRED }
                    if (startedUnpaired && state.phase == Phase.PAIRED) {
                        LaunchedEffect(Unit) {
                            startActivity(Intent(this@PairActivity, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP))
                            finish()
                        }
                    }
                    Box(Modifier.safeDrawingPadding()) {
                        PairScreen(state, code, server, onPair = vm::pair, onCancel = vm::cancelPairing, onForget = vm::forget)
                    }
                }
            }
        }
    }

    override fun onStart() {
        super.onStart()
        vm.hold()
    }

    override fun onStop() {
        vm.release()
        super.onStop()
    }
}
