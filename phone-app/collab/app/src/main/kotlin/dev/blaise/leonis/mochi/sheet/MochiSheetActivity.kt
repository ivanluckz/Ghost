package dev.blaise.leonis.mochi.sheet

import android.content.Context
import android.content.Intent
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.activity.enableEdgeToEdge
import dev.blaise.leonis.ui.LeonisTheme

/**
 * Mochi's sheet: a translucent activity that shows the conversation as a bottom sheet over whatever
 * is on screen. Opened by the buddy, the widget, the Mochi tab and (Plan 2, Task 7) the assistant gesture.
 */
class MochiSheetActivity : ComponentActivity(), SheetHost {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        enableEdgeToEdge()
        frost()
        Conversation.init(this)
        Conversation.host = this
        handle(intent)
        setContent { LeonisTheme { MochiSheet(Conversation, onDismiss = { finish() }) } }
    }

    override fun onResume() {
        super.onResume()
        dev.blaise.leonis.mochi.MochiService.sheetOpen(true)   // keep the floating buddy visible, docked, while the panel is up
    }

    override fun onPause() {
        if (!isChangingConfigurations) dev.blaise.leonis.mochi.MochiService.sheetOpen(false)
        super.onPause()
    }

    override fun onDestroy() {
        if (Conversation.host === this) Conversation.host = null
        dev.blaise.leonis.mochi.MochiService.sheetOpen(false)
        super.onDestroy()
    }

    /**
     * The frosted pane (Plan 4, after Haze): Android blurs the app behind the sheet when the phone
     * allows cross-window blur (off in Battery Saver and on some low-end builds); otherwise a deeper dim.
     */
    private fun frost() {
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND or android.view.WindowManager.LayoutParams.FLAG_BLUR_BEHIND)
        window.attributes = window.attributes.apply { blurBehindRadius = 56 }
        val apply = { blur: Boolean -> window.setDimAmount(if (blur) 0.18f else 0.5f) }
        apply(windowManager.isCrossWindowBlurEnabled)
        val listener = java.util.function.Consumer<Boolean> { apply(it) }
        windowManager.addCrossWindowBlurEnabledListener(listener)
        lifecycle.addObserver(object : androidx.lifecycle.DefaultLifecycleObserver {
            override fun onDestroy(owner: androidx.lifecycle.LifecycleOwner) { windowManager.removeCrossWindowBlurEnabledListener(listener) }
        })
    }

    /** Out of the way while Mochi reads or touches the app underneath; the conversation brings it back. */
    override fun stepAside() { moveTaskToBack(true) }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    private fun handle(i: Intent?) {
        if (i?.getBooleanExtra(EXTRA_FROM_ASSIST, false) == true) {
            val (text, shot) = AssistHolder.take()
            Conversation.setScreenContext(text, shot)
            i.removeExtra(EXTRA_FROM_ASSIST)
        }
        val prompt = i?.getStringExtra(EXTRA_PROMPT) ?: return
        i.removeExtra(EXTRA_PROMPT)
        when (prompt) {
            PROMPT_SCREEN -> Conversation.askAboutScreen()
            PROMPT_NOTES -> Conversation.showNotes()
            else -> Conversation.send(prompt)
        }
    }

    override fun finish() {
        super.finish()
        overridePendingTransition(0, 0)
    }

    companion object {
        const val EXTRA_PROMPT = "prompt"
        const val EXTRA_FROM_ASSIST = "from_assist"
        /** The buddy's "What's on my screen?" asks the conversation to look at the screen. */
        const val PROMPT_SCREEN = "@screen"
        /** The triage line's tap: the sorted shade, shown on the phone without asking the model. */
        const val PROMPT_NOTES = "@notes"

        fun intent(context: Context, prompt: String? = null, fromAssist: Boolean = false): Intent =
            Intent(context, MochiSheetActivity::class.java)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .apply { if (prompt != null) putExtra(EXTRA_PROMPT, prompt); putExtra(EXTRA_FROM_ASSIST, fromAssist) }
    }
}

/** What the assistant session captured for the sheet it opens: the screen's text and a screenshot, taken once. */
object AssistHolder {
    @Volatile private var screenshotBase64: String? = null
    @Volatile private var screenText: String? = null
    fun put(screenshotBase64: String?, screenText: String?) { this.screenshotBase64 = screenshotBase64; this.screenText = screenText }
    fun take(): Pair<String?, String?> = (screenText to screenshotBase64).also { screenText = null; screenshotBase64 = null }
}
