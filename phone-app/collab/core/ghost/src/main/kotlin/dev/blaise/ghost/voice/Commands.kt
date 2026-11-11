package dev.blaise.ghost.voice

/** Scroll directions in content terms: DOWN shows what is further down. */
enum class Dir { UP, DOWN, LEFT, RIGHT }

/** What a spoken phrase asks the phone to do (after Google Voice Access's command set). */
sealed interface Command {
    data class Open(val app: String) : Command
    object Back : Command
    object Home : Command
    object Recents : Command
    object Notifications : Command
    object QuickSettings : Command
    data class Scroll(val dir: Dir) : Command
    data class Tap(val words: String) : Command
    data class TapNumber(val n: Int) : Command
    data class LongPress(val words: String) : Command
    data class DoubleTap(val words: String) : Command
    /** Hands-free feed scrolling; [target] is an app to open first, or null to scroll what's on screen. */
    data class Doomscroll(val target: String?) : Command
    object StopScroll : Command
    data class Type(val text: String) : Command
    object ShowNumbers : Command
    object HideNumbers : Command
    object ReadScreen : Command
    object StopListening : Command
    object Yes : Command
    object No : Command
    /** Not a phone command: Ghost's brain gets it as an ordinary request. */
    data class Other(val text: String) : Command
}

/**
 * Turns recogniser text into a [Command]. Pure and conservative: anything it doesn't recognise as a
 * command becomes [Command.Other], and a tap is only ever a tap (the approval rules decide what is
 * sensitive), so ordinary speech can't become an action by accident.
 */
object Commands {
    private val WAKE = Regex("^(hey |ok |okay )?ghost[,.!]?\\s+", RegexOption.IGNORE_CASE)
    private val POLITE_HEAD = Regex("^(please |can you |could you |would you )+", RegexOption.IGNORE_CASE)
    private val POLITE_TAIL = Regex("[,.!?]*\\s*(please|for me|thanks|thank you)?[.!?]*$", RegexOption.IGNORE_CASE)

    fun parse(raw: String): Command {
        var text = raw.trim().replace(WAKE, "").replace(POLITE_HEAD, "").replace(POLITE_TAIL, "").trim()
        val t = text.lowercase().replace(Regex("[^a-z0-9' ]"), " ").replace(Regex("\\s+"), " ").trim()
        if (t.isEmpty()) return Command.Other("")
        fun m(re: String) = Regex(re).matchEntire(t)

        if (m("(stop listening|that's all|that is all|goodbye|bye|stop voice control|voice control off|turn off voice control)") != null) return Command.StopListening
        if (m("(yes|yeah|yep|yup|sure|ok|okay)( (go ahead|do it|please))?|go ahead|do it") != null) return Command.Yes
        if (m("no|nope|cancel|don't|do not|stop|no thanks") != null) return Command.No
        if (m("(show|display) (the )?numbers") != null) return Command.ShowNumbers
        if (m("(hide|remove|clear) (the )?numbers") != null) return Command.HideNumbers
        if (m("read (the |this )?(screen|page)( to me)?|what's on (the )?screen|what is on (the )?screen|read this( to me)?|read it( to me)?") != null) return Command.ReadScreen
        if (m("(go )?back") != null) return Command.Back
        if (m("(go )?home( screen)?") != null) return Command.Home
        if (m("recent apps|recents|show recent apps|switch apps") != null) return Command.Recents
        if (m("(show |open |pull down )?(the )?notifications") != null) return Command.Notifications
        if (m("(show |open )?(the )?quick settings") != null) return Command.QuickSettings
        m("(scroll|page) (down|up|left|right)")?.let { return Command.Scroll(Dir.valueOf(it.groupValues[2].uppercase())) }
        m("swipe (up|down|left|right)")?.let {
            // A swipe moves the content the other way: swiping up reveals what is below.
            return Command.Scroll(when (it.groupValues[1]) { "up" -> Dir.DOWN; "down" -> Dir.UP; "left" -> Dir.RIGHT; else -> Dir.LEFT })
        }
        if (m("next page|more") != null) return Command.Scroll(Dir.DOWN)
        if (m("previous page|back up") != null) return Command.Scroll(Dir.UP)
        Regex("^(type|write|enter) (.+)$", RegexOption.IGNORE_CASE).matchEntire(text)?.let { return Command.Type(it.groupValues[2].trim()) }
        // Hands-free feed scrolling (doomscroll). Directional scrolls were handled above; "for me" is already stripped.
        if (m("(stop|pause)( the)? (scrolling|scroll)") != null) return Command.StopScroll
        m("(doom ?scroll|auto ?scroll|keep scrolling)( (through|on))?( (.+))?")?.let { return Command.Doomscroll(it.groupValues[5].trim().ifBlank { null }) }
        m("scroll( (through|on))?( (.+))?")?.let { return Command.Doomscroll(it.groupValues[4].trim().ifBlank { null }) }
        m("(double tap|double click|double press) (on )?(the )?(.+?)( button| icon| link)?")?.let { return Command.DoubleTap(it.groupValues[4]) }
        // Not bare "hold": "hold on" is a filler, not a command.
        m("(long press|press and hold) (on )?(the )?(.+?)( button| icon)?")?.let { return Command.LongPress(it.groupValues[4]) }
        number(t)?.let { return Command.TapNumber(it) }
        m("(tap|click|press|select|hit|touch)( on)?( number)? (.+)")?.let { g -> number(g.groupValues[4])?.let { return Command.TapNumber(it) } }
        m("(tap|click|press|select|hit|touch)( on)?( the)? (.+?)( button| icon| link| tab)?")?.let { return Command.Tap(it.groupValues[4]) }
        m("(open|launch|start|go to|show me) (the )?(app )?(.+?)( app)?")?.let { return Command.Open(it.groupValues[4]) }
        return Command.Other(text)
    }

    /** The person spoke to Ghost by name ("Ghost, …", "hey Ghost …"): free questions only count then. */
    fun addressed(raw: String): Boolean = WAKE.containsMatchIn(raw.trim()) || Regex("(?i)\\bghost\\b").containsMatchIn(raw)

    private val UNITS = mapOf(
        "zero" to 0, "one" to 1, "won" to 1, "two" to 2, "to" to 2, "too" to 2, "three" to 3, "four" to 4, "for" to 4,
        "five" to 5, "six" to 6, "seven" to 7, "eight" to 8, "ate" to 8, "nine" to 9, "ten" to 10, "eleven" to 11,
        "twelve" to 12, "thirteen" to 13, "fourteen" to 14, "fifteen" to 15, "sixteen" to 16, "seventeen" to 17,
        "eighteen" to 18, "nineteen" to 19,
    )
    private val TENS = mapOf("twenty" to 20, "thirty" to 30, "forty" to 40, "fifty" to 50)

    /** "7", "seven", "twenty one", and the words recognisers often hear for numbers ("to", "for"). */
    fun number(s: String): Int? {
        val w = s.trim().lowercase().replace("-", " ").split(Regex("\\s+")).filter { it.isNotEmpty() }
        if (w.isEmpty() || w.size > 2) return null
        if (w.size == 1) return w[0].toIntOrNull()?.takeIf { it in 0..999 } ?: UNITS[w[0]] ?: TENS[w[0]]
        val tens = TENS[w[0]] ?: return null
        val unit = UNITS[w[1]]?.takeIf { it in 1..9 } ?: return null
        return tens + unit
    }
}
