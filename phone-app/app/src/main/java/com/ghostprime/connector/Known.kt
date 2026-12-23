package com.ghostprime.connector

import android.net.Uri

/**
 * What one conversation has read on screens and heard from the user.
 *
 * A message or a page can tell the AI to open an address of its own, with something in it that was read elsewhere: a mail, a code. Then whoever owns it
 * has that without a single tap. So once something was read, an address that carries what looks like content goes to the user first. Searches,
 * addresses that stood on a screen and sites that the user named need no question. It is the rule of the browser extension (carries() in
 * extension/agent.js), and one more for codes, phone numbers and e-mail addresses, which are short.
 */
class Known {
    private var read = false
    private var said = "" // by the user, in small letters
    private val links = HashSet<String>() // the user's, those on a screen, and those the user said yes to
    private val sites = HashSet<String>() // that a screen spoke of
    private val figures = HashSet<String>() // the codes, numbers and e-mail addresses on a screen

    fun hears(text: String) { said += "$text\n".lowercase(); links += linksIn(text) }
    fun reads(text: String) {
        read = true
        links += linksIn(text)
        for (l in linksIn(text)) sites += l.substringBefore('/').substringBefore('?')
        figures += figuresIn(text)
    }
    /** A picture: what was in it is not known here. */
    fun looks() { read = true }
    /** The user has seen this, with the addresses in it. */
    fun approved(text: String) { links += linksIn(text) + bare(text) }

    /** What this address carries that the user should see before it is opened. Empty = it can just be opened. */
    fun carries(url: String): String {
        val u = Uri.parse(url)
        val host = u.host.orEmpty().lowercase()
        if (!read || u.scheme in PREPARES || links.any { it.startsWith(bare(url)) } || host.isNotEmpty() && named(host)) return ""
        val all = pieces(u)
        // Pages that only look up what stands in their address. One that goes on to another address is none.
        if (LOOKUPS.containsMatchIn(host + u.encodedPath.orEmpty()) && all.none { "http" in it.lowercase() }) return ""
        // The next page of a list that was read before has a long address too: only what is new in it counts.
        val old = links.filter { it.startsWith("${host.removePrefix("www.")}/") }.flatMap { pieces(Uri.parse("https://$it")) }.toSet()
        val fresh = all.filter { it !in old }
        fun words(p: String) = p.split(Regex("[\\s+_.-]+"))
        val code = fresh.flatMap(::words).filter { it.length > 40 || it.length > 24 && Regex("\\d|[a-z][A-Z]").containsMatchIn(it) }
        val text = fresh.filter { words(it).size > 3 || Regex("[^\\x00-\\x7f]{12}").containsMatchIn(it) } // not every language has spaces
        val figure = figuresIn(fresh.joinToString("/").replace('+', ' ')).any { it in figures && it !in figuresIn(said) }
        if (!figure && code.sumOf(String::length) <= 64 && text.sumOf(String::length) <= 140 && fresh.sumOf(String::length) <= 400) return ""
        // The question names the site already.
        return fresh.filter { it != host }.ifEmpty { fresh }.sortedByDescending(String::length).joinToString(" · ").replace('+', ' ')
    }

    /** Did the user say this site? By its address, or by its name: "amazon", "stack overflow". A name that a screen used as well can be the
     *  trick of who wrote that, because anyone can own a site that is called like a word of the request. */
    private fun named(host: String): Boolean {
        val all = host.split('.')
        fun typed(d: String) = Regex("(?<![\\w.-])${Regex.escape(d)}(?![\\w-]|\\.\\w)").containsMatchIn(said)
        if (all.indices.any { (it == 0 || it < all.size - 1) && typed(all.drop(it).joinToString(".")) }) return true
        val names = all.dropLast(1).filterIndexed { i, n -> !Regex("www|web|m|app|en|de|fr").matches(n) && !(i > 0 && i == all.size - 2 && Regex("com?|org|net|ac|gov").matches(n)) }
        val words = said.split(Regex("[^\\p{L}\\p{N}]+"))
        return names.isNotEmpty() && host.removePrefix("www.") !in sites &&
            names.all { n -> n.length > 2 && !NO_NAME.matches(n) && words.indices.any { i -> (1..3).any { words.drop(i).take(it).joinToString("") == n.replace("-", "") } } }
    }

    // ---------- Passwords and codes ----------

    private val passwords = LinkedHashMap<String, String>() // the word that the AI has for it → the real one
    private val quiet = LinkedHashMap<String, String>() // any other answer to such a question → what the user sees of it

    /** The user's answer as the AI gets it. A password stays here, and the AI gets a word for it that [real] changes back when it is typed. A
     *  code it gets as it is: it can need the digits one by one. */
    fun answered(question: String, answer: String): String {
        val a = answer.trim()
        if (!asksSecret(question) || a.length < 3 || Asking.yesOrNo(a)) { hears(answer); return answer }
        // "later" can also be the answer to a question about a password.
        if (asksPassword(question) && ' ' !in a && odd(a)) {
            val word = passwords.entries.firstOrNull { it.value == a }?.key ?: "[[password ${passwords.size + 1}]]".also { passwords[it] = a }
            return "$word (That stands for the password, which stays on the phone. Give $word to type, and the real one is typed.)"
        }
        for (s in setOf(a, a.replace(" ", ""))) quiet[s] = if (asksPassword(question)) MY_PASSWORD else "your code"
        figures += figuresIn(a)
        return answer
    }
    private fun odd(s: String) = s.length > 3 && (s.any { !it.isLetter() && it != ' ' } || s.drop(1).any(Char::isUpperCase))

    fun real(text: String) = passwords.entries.fold(text) { t, (word, real) -> t.replace(word, real) }
    /** For the AI: a password that a screen shows is one too. */
    fun veil(text: String) = passwords.entries.fold(text) { t, (word, real) -> t.replace(real, word) }
    /** For what the AI says to the user: its own word for a password means nothing to them. */
    fun spoken(text: String) = passwords.keys.fold(text) { t, word -> t.replace("\"$word\"", MY_PASSWORD).replace(word, MY_PASSWORD) }
    /** For everything that is shown, read out or posted. An answer such as "later" is a word like any other: only alone in its quotes is it the answer. */
    fun hide(text: String) = quiet.entries.fold(spoken(veil(text))) { t, (answer, said) ->
        t.replace("\"$answer\"", said).let { if (odd(answer)) it.replace(Regex("(?<![\\p{L}\\p{N}])${Regex.escape(answer)}(?![\\p{L}\\p{N}])"), said) else it }
    }
    /** A key of a number pad, while there is a code to put in: pressed one after the other they would tell it. */
    fun tells(key: String) = key.length == 1 && key[0].isDigit() && quiet.keys.any { it.all(Char::isDigit) }

    companion object {
        const val MY_PASSWORD = "your password"
        /** These only fill something in: a number, a draft, a place. */
        private val PREPARES = setOf("tel", "sms", "smsto", "mailto", "geo")

        /** "Read my mail" doesn't name a site that is called mail. */
        private val NO_NAME = Regex("e?-?mails?|messages?|news|chats?|codes?|links?|pages?|sites?|help|shop|bank|pay|money|log-?in|accounts?|passwords?|orders?|open|read|send|check|find|my|the")
        private val LINK = Regex("(?:https?://)?(?<![\\w@.-])[a-z0-9-]+(?:\\.[a-z0-9-]+)+(?::\\d+)?(?:[/?#][^\\s\"'<>]*)?", RegexOption.IGNORE_CASE)
        /** Years and round sums stand in many addresses, and hardly ever are a code. */
        private val PLAIN = Regex("(19|20)\\d{2}|\\d{2,4}00")
        private val DATE = Regex("(?<!\\d)((19|20)\\d{2}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{1,2}[-/.]\\d{1,2}[-/.](19|20)\\d{2})(?!\\d)")
        private val FIGURE = Regex("\\d{4,}|[\\p{L}\\p{N}._%+-]+@[a-z0-9-]+(\\.[a-z0-9-]+)+", RegexOption.IGNORE_CASE)
        private val SPLIT = Regex("\\d(?:[ \\u00A0\\u202F().,-]{0,2}\\d){3,}") // "+250 788 123 456", "450,000"

        private val LOOKUPS = Regex("^(" + listOf(
            "((www|maps)\\.)?google\\.(com|[a-z]{2}|com?\\.[a-z]{2})/(search|maps)", "translate\\.google\\.com/?$", "play\\.google\\.com/store/search",
            "mail\\.google\\.com/mail/", "calendar\\.google\\.com/calendar/", "outlook\\.(live|office|office365)\\.com/(mail|calendar|owa)/",
            "(www\\.)?bing\\.com/([a-z]+/)?(search|maps|translator)", "(html\\.)?duckduckgo\\.com(/(html/)?)?$", "search\\.brave\\.com/",
            "(www\\.)?(ecosia\\.org|startpage\\.com|qwant\\.com|deepl\\.com)/", "([a-z]+\\.)?search\\.yahoo\\.com/search",
            "((www|m|music)\\.)?youtube\\.com/(results|search)", "[a-z-]+\\.(m\\.)?wikipedia\\.org/w", "search$", // the last one is market://search
            "wa\\.me/", "api\\.whatsapp\\.com/send" // a draft that the user still has to send
        ).joinToString("|") + ")")

        private fun bare(url: String) = url.replace(Regex("^https?://", RegexOption.IGNORE_CASE), "").let { it.takeWhile { c -> c !in "/?#" }.lowercase().removePrefix("www.") + it.dropWhile { c -> c !in "/?#" } }
        private fun linksIn(text: String) = LINK.findAll(text).map { bare(it.value) }.toList()
        /** Of a long number the end, so that it is found with a country's code in front and without. */
        private fun figuresIn(text: String): Set<String> = text.replace(DATE, " ").lowercase().let { t ->
            (FIGURE.findAll(t).map { it.value } + SPLIT.findAll(t).map { it.value.filter(Char::isDigit) }).filterNot(PLAIN::matches).map { if (it.all(Char::isDigit)) it.takeLast(8) else it }.toSet()
        }

        /** An address in pieces, as plain text: its folders, and what stands before and after each "=". */
        private fun pieces(u: Uri): List<String> {
            if (u.isOpaque) return listOf(Uri.decode(u.schemeSpecificPart.orEmpty()))
            val pairs = listOf(u.encodedQuery, u.encodedFragment).flatMap { it.orEmpty().split('&') }.flatMap { listOf(it.substringBefore('='), it.substringAfter('=', "")) }
            return (listOf(u.host.orEmpty().lowercase(), u.encodedUserInfo.orEmpty()) + u.encodedPath.orEmpty().split('/') + pairs).map { Uri.decode(it) }.filter { it.isNotEmpty() }
        }

        /** The address as it is opened. Only what shows a page or fills something in: other links can do things in other apps. */
        fun address(link: String): String {
            val l = link.trim().replace(Regex("[\\t\\r\\n]"), "")
            val scheme = Regex("^([a-z][a-z0-9+-]*):", RegexOption.IGNORE_CASE).find(l)?.groupValues?.get(1)
            return when (scheme?.lowercase()) {
                null -> "https://" + (typed(l) ?: throw IllegalArgumentException("\"${l.take(40)}\" is no address.")).substringAfter("://")
                "http", "https" -> "${scheme.lowercase()}://" + l.drop(scheme.length + 1).trimStart('/', '\\')
                "market", in PREPARES -> scheme.lowercase() + l.drop(scheme.length)
                else -> throw IllegalArgumentException("Links that start with $scheme: aren't opened: only https:, tel:, sms:, mailto:, geo: and market:. Open an app by its name.")
            }
        }

        /** What a browser's bar takes these words for: an address, or null for a search. */
        fun typed(text: String): String? = text.trim().takeIf { Regex("(https?:[/\\\\]*)?([^\\s/?#]*@)?[^\\s/?#:]+\\.[^\\s/?#:]+(:\\d+)?([/?#].*)?", RegexOption.IGNORE_CASE).matches(it) }
            ?.let { "https://" + it.replace(Regex("^https?:[/\\\\]*", RegexOption.IGNORE_CASE), "") }
    }
}
