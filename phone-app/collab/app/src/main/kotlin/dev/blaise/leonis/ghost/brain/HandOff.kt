package dev.blaise.leonis.ghost.brain

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.widget.Toast
import dev.blaise.ghost.care.RelayTargets

/**
 * "Open Gemini" (the sheet's Gemini button): shows Gemini's own screen on the phone and puts the
 * question on the clipboard so it's one paste away. Order on the A05: the Gemini app's share (it
 * drops the text straight into a new chat) → the Gemini app launcher → the Google app's assistant
 * (which is Gemini on this phone) → the Gemini web app. A plain share to the Google app is skipped:
 * it opens Google Search, not Gemini.
 */
object HandOff {
    fun handToGemini(context: Context, text: String) {
        val pm = context.packageManager
        val prompt = text.trim()
        if (prompt.isNotEmpty()) copy(context, prompt)

        // The Gemini app, if installed, takes shared text straight into a new chat.
        if (prompt.isNotEmpty()) {
            val share = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, prompt)
                .setPackage(RelayTargets.GEMINI_APP).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            if (pm.resolveActivity(share, 0) != null && start(context, share)) return
        }

        // Gemini's own interface (its app, else the Google app's Gemini assistant); the text is on the clipboard.
        val openers = listOf(
            Intent(Intent.ACTION_MAIN).setPackage(RelayTargets.GEMINI_APP).addCategory(Intent.CATEGORY_LAUNCHER),
            Intent(Intent.ACTION_ASSIST).setPackage(RelayTargets.GOOGLE_APP),
            Intent(Intent.ACTION_VOICE_COMMAND).setPackage(RelayTargets.GOOGLE_APP),
        )
        for (i in openers) {
            if (pm.resolveActivity(i, 0) != null && start(context, i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))) {
                if (prompt.isNotEmpty()) toast(context, "Your question is copied — paste it into Gemini.")
                return
            }
        }

        // Last resort: the web app.
        if (start(context, Intent(Intent.ACTION_VIEW, Uri.parse("https://gemini.google.com/app")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) && prompt.isNotEmpty())
            toast(context, "Your question is copied — paste it into Gemini.")
    }

    private fun start(context: Context, intent: Intent): Boolean = runCatching { context.startActivity(intent) }.isSuccess

    private fun copy(context: Context, text: String) {
        runCatching { context.getSystemService(ClipboardManager::class.java).setPrimaryClip(ClipData.newPlainText("Ghost", text)) }
    }

    private fun toast(context: Context, text: String) {
        runCatching { Toast.makeText(context, text, Toast.LENGTH_SHORT).show() }
    }
}
