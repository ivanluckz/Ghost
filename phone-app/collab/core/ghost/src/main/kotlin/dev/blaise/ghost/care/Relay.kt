package dev.blaise.ghost.care

import dev.blaise.ghost.brain.ScreenText

sealed interface RelayState {
    object Waiting : RelayState
    data class Done(val reply: String) : RelayState
    object TimedOut : RelayState
}

object RelayTargets {
    const val GOOGLE_APP = "com.google.android.googlequicksearchbox"
    const val GEMINI_APP = "com.google.android.apps.bard"
    fun isGemini(pkg: String?): Boolean = pkg == GOOGLE_APP || pkg == GEMINI_APP
}

/**
 * Watches the Gemini screen while it answers (spec §3b): the reply is the last long text block that
 * is not the prompt or the app's own chrome, and it is done once it has stopped changing for
 * [stableMs]. Gives up [limitMs] after the first look.
 */
class RelayReader(
    private val prompt: String,
    private val stableMs: Long = 1500,
    private val limitMs: Long = 25_000,
) {
    private var startMs = -1L
    private var seenBefore: Set<String> = emptySet()

    /** Everything on screen before the question was sent (an earlier chat, suggestions) is never the answer. */
    fun baseline(texts: List<String>) { seenBefore = texts.map { it.trim() }.toSet() }
    private var candidate: String? = null
    private var sinceMs = 0L

    /** Feeds serialized screen text; plain (ref-less) lines are the text blocks. */
    fun feed(nowMs: Long, screenText: String): RelayState =
        feedTexts(nowMs, ScreenText.lines(screenText).filter { it.ref == null }.map { it.label })

    /** Feeds the full texts of the non-interactive nodes, top to bottom. */
    fun feedTexts(nowMs: Long, texts: List<String>): RelayState {
        if (startMs < 0) startMs = nowMs
        val all = texts.map { it.trim() }
        // Only what comes after the question itself, when the question is on screen.
        val p = prompt.trim().lowercase()
        val asked = all.indexOfLast { it.lowercase().trimEnd('…').let { t -> t == p || (t.length > MIN_LEN && p.startsWith(t)) } }
        val after = if (asked >= 0) all.drop(asked + 1) else all
        val pick = after.filter { it !in seenBefore }.lastOrNull(::isReply)
        if (pick == null) candidate = null
        else if (pick != candidate) { candidate = pick; sinceMs = nowMs }
        val c = candidate
        if (c != null && nowMs - sinceMs >= stableMs) return RelayState.Done(c)
        if (nowMs - startMs > limitMs) return RelayState.TimedOut
        return RelayState.Waiting
    }

    private fun isReply(t: String): Boolean {
        if (t.length <= MIN_LEN) return false
        val norm = t.lowercase().trimEnd('…')
        val p = prompt.trim().lowercase()
        if (norm == p || (p.startsWith(norm) && norm.length > MIN_LEN)) return false
        return CHROME.none { norm.startsWith(it) }
    }

    companion object {
        private const val MIN_LEN = 20
        private val CHROME = listOf("ask gemini", "type, talk or share", "listening", "gemini can make mistakes", "gemini may display inaccurate", "talk to gemini", "hi, i'm gemini", "hello again")
    }
}
