package com.ghostprime.connector

import java.text.Normalizer

// When the user is asked before the agent presses something. Only words here and nothing of Android, so that long lists of real buttons can
// be tried (AskingTest). It is a net under the AI's own request_approval and not a wall. A question that comes for everything is approved
// without reading, so what doesn't ask matters as much as what does.

/** What can't be taken back. YES is a button that says yes to whatever is written above it. */
enum class Risk { SEND, PAY, DELETE, CALL, LET, YES }

/** A button, with all that its app says about it. */
class Button(
    val own: List<String>, // its words and its description. Without any, what is written inside it: a line for each piece
    val id: String = "", // what its app calls it, in words: "send button"
    val real: Boolean = false, // a real button, and not a row of a list
    val field: Boolean = false,
    val switch: Boolean = false,
    val drafts: List<String>? = null, // what is written in the boxes of this screen that don't search. null = it has no such box
    val beside: Boolean = false, // it stands next to one of those that are filled in
    around: () -> String = { "" }
) {
    /** The words of the dialog, or of the part of the page, that it belongs to. */
    val around by lazy(around)
    /** As the user would call it: an arrow that is described as "Send" is "Send". */
    val name: String get() {
        val said = own.filter { w -> w.any(Char::isLetterOrDigit) }.ifEmpty { own }.map(String::trim).distinct()
        return said.filter { w -> said.none { it != w && w in it } }.joinToString(" · ").replace("\n", " · ").ifEmpty { id }
    }
}

/** A question to the user, and what an earlier yes has to hold so that it needn't be asked. */
class Ask(val action: String, val details: String, val risks: Set<Risk>, val label: String = "", val drafts: List<String> = emptyList(), val around: String = "") {
    /** The same question, whatever a clock or a counter in it says by now. */
    fun same(other: Ask?) = other != null && Asking.still("$action $details") == Asking.still("${other.action} ${other.details}")
}

object Asking {
    /** In the languages of Spoken.TAGS. The laptop asks by the same words before it taps something here by its name: pc-app, confirm-gate.js. */
    val WORDS: Map<Risk, List<String>> = mapOf(
        Risk.SEND to listOf(
            "send|submit|post|publish|repost|retweet|tweet|share now|your story|(share|post) to (\\p{L}+ )?story|go live",
            "envoyer|soumettre|publier|poster|tweeter|partager maintenant|votre story|(partager|publier) (en|dans|à) (\\p{L}+ )?story",
            "k?ohereza|(gu)?tangaza",
            "tuma|wasilisha|chapisha",
            "(ab|ver)?senden|(ab|ver)?schicken|posten|twittern|veröffentlichen|einreichen|jetzt teilen|deine story|in (\\p{L}+ )?story teilen"
        ),
        Risk.PAY to listOf(
            "buy|pay|pay ?bill|purchase|check ?out(?! (time|date|our|my|this|these|the|what|how|more) ?)|order now|(?<!\\p{L} )order$|place (\\p{L}+ )?(order|bid)|complete (\\p{L}+ )?(order|purchase|payment|booking)|(make|proceed to|continue to) (\\p{L}+ )?payment|book now|reserve|donate|transfer|withdraw|cash ?out|top ?up|recharge(?! \\p{L})|(un)?subscribe|start ([\\p{L}\\d-]+ )*trial|(order|request) (an? )?(ride|taxi|cab|money|uber\\p{L}*|bolt)",
            "acheter|(?<!à )payer|commander|(passer|valider|finaliser) (la |ma |une )?commande|passer à la caisse|(procéder|passer) au paiement|réserver|demander une course|faire un don|transférer (de l'|des )?(argent|fonds)|(faire|effectuer) (un|le) (paiement|virement|transfert)|recharger (\\p{L}+ )?(compte|crédit|forfait)|(s'|se dés)abonner|abonnez-vous|se désinscrire",
            "k?ugura|gura|(kw)?ishyura|(ku)?bikuza",
            "nunua|lipa|lipia|agiza|hamisha|toa pesa|changia",
            "kaufen|(?<!zu )(be)?zahlen|zur kasse|(kauf|bestellung|abo) abschließen|bestellung (aufgeben|abschicken)|bestellen|buchen|reservieren|fahrt anfordern|spenden|überweisen|überweisung ausführen|auszahlen|abheben|aufladen|abonnieren|abbestellen"
        ),
        Risk.DELETE to listOf(
            "delete|remove|uninstall|erase|discard|wipe|clear (\\p{L}+ )?(chats?|messages|conversations?|history|data|storage)|empty (the )?(recycle )?(trash|bin|spam)|format (\\p{L}+ )*(card|storage|drive)|(move|send) to (the )?(trash|bin)|factory (data )?reset|reset (phone|all settings|network settings)|cancel (\\p{L}+ )?(order|booking|reservation|subscription|membership|ride|trip)|(close|deactivate) (\\p{L}+ )?account|unfriend|(exit|leave) (the )?(group|channel|community)",
            "supprimer|effacer(?= \\p{L})|formater|désinstaller|retirer|vider (la |le |les )?(corbeille|discussions?|messages|historique)|(mettre|déplacer) (à|dans|vers) la corbeille|réinitialiser|résilier|annuler (la |ma |l')?(commande|réservation|abonnement|course)|quitter (le groupe|la communauté|la chaîne)",
            "(gu)?siba|(gu)?kuraho",
            "futa|ondoa|sanidua|(toka|ondoka) kwenye kikundi",
            "löschen|entfernen|deinstallieren|(papierkorb|verlauf|chats?) leeren|in den papierkorb|zurücksetzen|formatieren|verwerfen|kündigen|stornieren|(gruppe|community|kanal) verlassen"
        ),
        Risk.CALL to listOf(
            "call|dial|redial|answer",
            "(?<!me )(r)?appeler|appel (vocal|vidéo|audio)|décrocher|répondre à l'appel",
            "(gu)?hamagara|(kw)?itaba",
            "piga(?! \\p{L})|piga simu|pokea simu|simu ya (video|sauti)",
            "anrufen|(sprach|video)anruf"
        ),
        Risk.LET to listOf(
            "install|allow|grant|authori[sz]e|while using the app|only this time|activate this device admin\\p{L}*", "installer|autoriser|lorsque vous utilisez l'appli(cation)?|uniquement cette fois(-ci)?", "(kw)?emerera", "sakinisha|ruhusu",
            "installieren|zulassen|erlauben|(während der|bei) nutzung der app|nur dieses mal"
        ),
        Risk.YES to listOf("confirm|approve|accept", "confirmer|valider|approuver|j'accepte|accepter", "(kw)?emeza|(kw)?emera", "thibitisha|idhinisha|kubali", "bestätigen|genehmigen|akzeptieren|annehmen")
    )

    private fun net(vararg words: String) = Regex("(?<!\\p{L})(${words.joinToString("|")})(?!\\p{L})", RegexOption.IGNORE_CASE)
    /** For what is nothing but one of these. */
    private fun only(vararg words: String) = Regex("(${words.joinToString("|")})[.!]*", RegexOption.IGNORE_CASE)
    private infix fun Regex.on(s: String) = containsMatchIn(s)
    private val NETS = WORDS.mapValues { (_, w) -> net(*w.toTypedArray()) }

    /** These open a list of apps or people, unless there is a box to write something along: then they send. */
    private val SHARE = net("share|partager|sangiza|shiriki|teilen")
    /** And these open a box, unless something is written in it. */
    private val REPLY = net("reply|comment(?! \\p{L})|forward|répondre|commenter|transférer|subiza|jibu|sambaza|antworten|kommentieren|weiterleiten")
    /** These say nothing by themselves: what is written above them does. */
    private val OK = only("ok|okay|yes|continue|proceed|(i )?agree|go ahead|clear", "oui|continuer|d'accord|poursuivre|effacer|transférer", "yego|komeza|nibyo", "ndiyo|ndio|sawa|endelea", "ja|weiter|fortfahren|einverstanden|(ich )?(zustimmen|stimme zu)")
    private val SERIOUS = net("payment|paying|sending|deleting|be charged|permanently|be undone|paiement|définitivement|irréversible|transférer (?=\\d)|zahlung|endgültig|rückgängig|malipo|ku(tuma|lipa|nunua|futa)")
    private val OVER = net("success\\p{L}*|sent|received|completed|failed|envoyée?|reçue?|effectuée?|réussie?|échoué|gesendet|erhalten|erfolgreich|fehlgeschlagen|imetumwa|imefanikiwa")
    private val COOKIES = net("cookies?|vidakuzi")
    private val PRIVACY = net("privacy|confidentialité|vie privée|datenschutz\\p{L}*|faragha")

    /** Phrases that have such a word in them and do no harm. */
    private val HARMLESS = net(
        "(missed|end|recent|incoming|outgoing|declined|ongoing|no|leave|return to|back to) (\\p{L}+ )?call", "(?<!clear )call (history|logs?|settings|details|recordings?|waiting|forwarding|duration|volume|ended|info|quality)", "dial ?pad",
        "(send|post|pay|purchase|checkout|transfer|withdraw|top ?up|donate|install|repost) (history|settings|details|status|info|options|methods?|limits?|fees?)", "(file|bank|wire) transfers?",
        "send (\\p{L}+ )?feedback|envoyer (\\p{L}+ )?(commentaires?|avis)|feedback senden|erneut senden|undo send", "submit a (ticket|request|review)",
        "confirm (\\p{L}+ )?(e-?mail|phone|number|password|address|location)|(valider|confirmer) (le |mon |votre )?(code|numéro|e-mail|mot de passe)",
        "(re)?send (me |you )?(a |the )?(new |\\p{L}*verification |security |sms )?(code|otp)", "envoyer (un |le )?code", "code (erneut )?senden",
        "(new|create|start|write|edit|view|see|open|save|pin) (a |the |this )?post", "buy (it )?again", "buy (&|and) sell", "buy (one|\\d+),? get", "(google|apple|samsung|g|shop|airtel|momo|amazon) ?pay", "package installer", "without accepting|sans accepter"
    )
    /** What is taken out of these is soon put back. */
    private val PETTY = net("cart|basket|filters?|cache|search(?! history)|text(?! message)|favou?rites|wish ?list|playlist|queue|panier|filtres?|recherche|texte|favoris|warenkorb|suche|eingabe|favoriten")
    private const val ORDER = "(\\p{L}+ )?(order|booking|reservation|subscription|membership|ride|trip)"
    private val NOT = Regex("^(don't|do not|not|no|never|deny|decline|skip|dismiss|cancel(?! $ORDER)|ne pas|non|jamais|refuser|annuler(?! (la |ma |l')?(commande|réservation|abonnement|course))|nein|nie|abbrechen|ablehnen|oya|ntu\\p{L}+|hapana|ghairi|kataa|usi\\p{L}+)(?!\\p{L})|(?<!\\p{L})(nicht|abbrechen)(?!\\p{L})", RegexOption.IGNORE_CASE)
    private val HELP = Regex("^((how|what|why|when|where|who|which|pourquoi|que|quel(le)?s?|wie|was|warum|wann|jinsi|kwa nini|nini)(?!\\p{L})|comment \\p{L}|qu')", RegexOption.IGNORE_CASE)

    private const val MONEY = "rwf|frw|usd|eur|kes|ksh|tzs|tsh|ugx|ush|cfa|fcfa|xaf|xof|fbu|[€£₦\$]"
    private val WORD = Regex("(?<!\\p{L})(?!(?:$MONEY)(?!\\p{L}))\\p{L}[\\p{L}'-]*", RegexOption.IGNORE_CASE)
    private val FILLER = Regex("(now|jetzt|maintenant|sasa|nonaha|$MONEY|[\\d.,\\s!:])*", RegexOption.IGNORE_CASE)
    private val PIECES = Regex(",\\s+|\\s+[·•|]\\s+|\\s*[\\n()]\\s*")
    /** The time or the day in a row of a list. */
    private val WHEN = only("\\d{1,2}[:.h]\\d{2}( ?[ap]\\.?m)?", "\\d{1,2}[/.-]\\d{1,2}([/.-]\\d{2,4})?", "\\d+ ?(s|m|h|d|w|j|min|mins|std|hrs?|hours?|minutes?|days?|weeks?|sem|tage?)( ago)?", "(\\d{1,2} )?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|janv|févr|mars|avr|mai|juin|juil|août|sept|déc|okt|dez)\\p{L}*( \\d{1,2})?",
        "today|yesterday|now|hier|aujourd'hui|heute|gestern|leo|jana|ejo", "(mon|tue|wed|thu|fri|sat|sun)(\\p{L}*day)?", "lun|mar|mer|jeu|ven|sam|dim|mo|di|mi|do|fr|sa|so")

    private val MENU = Regex("(?<!\\d)1 ?[).:-].*(?<!\\d)2 ?[).:-]", RegexOption.DOT_MATCHES_ALL)
    private val ANSWERS = net("\\d{3}", "yes|no|ok|continue|proceed", "oui|non|continuer", "yego|oya|komeza", "ndiyo|ndio|hapana|sawa|endelea", "ja|nein|weiter")
    /** "1" and Send in the menu of *182# picks a line of it and sends nobody anything. With a sum, somebody's number or a yes and a no in it, it is the question at the end. */
    private fun picks(b: Button): Boolean = b.drafts.orEmpty().run { isNotEmpty() && all { it.length < 3 && it.all(Char::isDigit) } } &&
        plain(b.around).let { MENU on it && listOf(AMOUNT, ANSWERS, NETS.getValue(Risk.YES)).none { net -> net on it } }

    /** What an app calls a button is only looked at when the button says nothing, or something that is not known here. */
    private const val IDS = "send|pay|buy|purchase|transfer|withdraw|uninstall|install|allow|publish"
    private val ID = net(IDS)
    private val ID_ALONE = net("$IDS|checkout|delete|confirm|call|dial|answer|submit")
    private val ID_NOT = net("history|logs?|list|row|item|tab|title|name|amount|label|status|count|info|settings|header|search|filter|login|signin|code|otp|cancel|deny|dont|not|no|missed|recent")

    private fun plain(s: String) = Normalizer.normalize(s, Normalizer.Form.NFC).replace('’', '\'').replace(Regex("[ \\t\\u00A0\\u202F]+"), " ").trim()

    /** What pressing this may do that can't be taken back. Empty = nobody has to be asked. */
    fun risks(b: Button): Set<Risk> {
        if (b.field) return emptySet()
        val labels = b.own.map(::plain).filter { w -> w.any(Char::isLetterOrDigit) }
        val found = LinkedHashSet<Risk>()
        for (w in labels) {
            // A row of a list has the words of other people in it: "Mom · Please call me · 10:42". Only a short piece that is all about it counts.
            val row = w.split(PIECES).filter(String::isNotBlank)
            if (row.size > 2 || row.size == 2 && !b.real) {
                val timed = row.any(WHEN::matches)
                for (p in row) if (long(p) <= 3) found += look(p, b) { at, s -> if (timed) FILLER.matches(s.removeRange(at)) else at.first == 0 || at.last == s.lastIndex }
            } else if (long(w) <= if (b.real) 8 else 4) {
                found += look(w, b)
                if (found.isEmpty() && OK.matches(w) && serious(b.around)) found += Risk.YES
            }
        }
        if (found.isEmpty() && !(ID_NOT on b.id) && (if (labels.isEmpty()) ID_ALONE else ID) on b.id && labels.none { '\n' in it || long(it) > (if (b.real) 8 else 4) || NOT on it || HELP on it || HARMLESS on it })
            found += NETS.filterValues { it on b.id }.keys
        // Nothing says what it is, and next to it stands something that somebody has written.
        if (found.isEmpty() && b.beside && labels.isEmpty()) found += Risk.SEND
        if (Risk.SEND in found && picks(b)) found -= Risk.SEND
        if (b.switch) found.retainAll(setOf(Risk.LET)) // it can be switched back, but what it let in meanwhile stays
        if (Risk.YES in found || Risk.LET in found) {
            val all = (labels + plain(b.around)).joinToString("\n")
            if (COOKIES on all || PRIVACY on all && !serious(b.around)) found -= setOf(Risk.YES, Risk.LET)
        }
        return found
    }

    private fun long(s: String) = WORD.findAll(s).count()

    private fun look(label: String, b: Button, counts: (IntRange, String) -> Boolean = { _, _ -> true }): Set<Risk> {
        val s = label.replace(HARMLESS, " ").trim()
        if (NOT on s || HELP on s) return emptySet()
        fun has(net: Regex) = net.findAll(s).any { counts(it.range, s) }
        val found = NETS.filterValues { has(it) }.keys.toMutableSet()
        if (b.drafts != null && has(SHARE) || b.drafts.orEmpty().any(String::isNotBlank) && has(REPLY)) found += Risk.SEND
        if (Risk.DELETE in found && PETTY on s) found -= Risk.DELETE
        return found
    }

    /** These words are about something that can't be taken back, and it hasn't happened yet. */
    private fun serious(around: String): Boolean {
        val s = plain(around).replace(HARMLESS, " ")
        return s.length <= 500 && !(OVER on s) && !(COOKIES on s) && (SERIOUS on s || NETS.any { (r, net) -> r != Risk.YES && net on s })
    }

    /** What the user is asked before this is pressed. null = nothing. */
    fun question(b: Button): Ask? {
        val risks = risks(b).ifEmpty { return null }
        fun line(s: String) = s.replace(Regex("\\s+"), " ").trim() // as it stands there: this is shown
        val name = line(b.name)
        val drafts = b.drafts.orEmpty().map(::line).filter(String::isNotEmpty)
        val written = drafts.joinToString(" · ")
        val around = line(b.around)
        if (name.isEmpty() || name == line(b.id) && !(ID_ALONE on name)) return Ask("Tap the button next to \"${written.take(80)}\"", "", risks, "", drafts, around)
        val out = if (risks.any { it == Risk.SEND || it == Risk.PAY || it == Risk.YES }) written.take(300) else ""
        val says = if (Risk.SEND in risks && out.isNotEmpty() || around.isEmpty() || around == name) "" else "The screen says: ${around.take(300)}"
        return Ask("Tap \"${name.take(120)}\"", listOf(out, says).filter(String::isNotEmpty).joinToString("\n"), risks, name, drafts, around)
    }

    // ---------- One question for one thing ----------

    private const val DIGITS = "\\d+(?:[., '\\u00A0\\u202F]\\d{3})*(?:[.,]\\d{1,2}(?!\\d))?"
    private val NUMBER = Regex(DIGITS)
    private val AMOUNT = Regex("(?:$MONEY) ?($DIGITS)|($DIGITS) ?(?:$MONEY|f)(?!\\p{L})", RegexOption.IGNORE_CASE)
    private val CLOCK = Regex("(?<![\\d.,:])\\d{1,2}[:h]\\d{2}(:\\d{2})?(?![\\d:])( ?[ap]\\.?m)?|\\(\\d+\\+?\\)|(?<![\\d.,])\\d+ ?(s|sec|seconds?)(?!\\p{L})|\\d+(?= ?\\p{L}+ ago(?!\\p{L}))|(?<=(il y a|vor) )\\d+", RegexOption.IGNORE_CASE)
    private fun digits(n: String) = n.replace(Regex("[.,]\\d{1,2}$"), "").filter(Char::isDigit)
    private fun numbers(s: String) = NUMBER.findAll(plain(s).replace(CLOCK, " ")).map { digits(it.value) }.toSet()
    private fun amounts(s: String) = AMOUNT.findAll(plain(s)).map { m -> digits(m.groupValues.drop(1).first(String::isNotEmpty)) }.toSet()
    private fun words(s: String) = plain(s).lowercase().replace(Regex("[^\\p{L}\\p{N}]+"), " ").trim()
    /** Whole words, so that "hi" isn't found in "this". A heart has none and is looked for as it is. "5000" is in "RWF 5,000", and a phone number is
     *  the same with and without the country in front. */
    private fun has(all: String, s: String): Boolean {
        val figures = s.filter(Char::isDigit)
        if (figures.isNotEmpty() && s.none(Char::isLetter)) return digits(s.trim()) in numbers(all) || figures.length > 8 && figures.takeLast(8) in all.filter(Char::isDigit)
        return words(s).let { if (it.isEmpty()) s.trim() in all else " $it " in " ${words(all)} " }
    }
    /** How the AI also puts it when it asks by itself: "Text Mom …", "Order two pizzas". */
    private val SAID = mapOf(
        Risk.SEND to net("text|message|tell|write|share|reply|forward|répondre|partager|écrire|andika|jibu|shiriki|kutuma|antworten|schreiben|teilen"),
        Risk.PAY to net("order|book|kulipa|kununua"), Risk.DELETE to net("clear|empty|cancel|kufuta"), Risk.CALL to net("ring|phone|kupiga")
    )

    /** A yes for one chat is none for these. */
    private val MORE = net("all|every\\p{L}+|accounts?|data|phone|reset", "tou(te)?s|comptes?|données|téléphone", "alles?|konto|konten|daten|gerät", "yote|zote|akaunti|data", "konti|byose|zose|yose")

    /** What it is about. For an OK that is what stands above it. */
    fun kinds(q: Ask): Set<Risk> = (q.risks - Risk.YES).ifEmpty { NETS.filter { (r, net) -> r != Risk.YES && net on plain(q.around) }.keys }

    /** Is this what the user said yes to just now? Then it isn't asked again. What goes out and what it costs must have been in it. */
    fun covers(yes: String, q: Ask): Boolean {
        val said = numbers(yes)
        val y = plain(yes)
        if (!said.containsAll(numbers(q.label) - "1") || MORE on plain(q.label) && !(MORE on y)) return false
        if (Risk.SEND in q.risks && q.drafts.isNotEmpty()) return q.drafts.all { has(y, it) }
        if (amounts(q.around).run { isNotEmpty() && none(said::contains) }) return false
        if ((Risk.PAY in q.risks || Risk.YES in q.risks) && !said.containsAll(q.drafts.flatMap(::numbers).filter { it.length > 2 })) return false
        val kinds = kinds(q)
        return kinds.isEmpty() || kinds.any { NETS.getValue(it) on y || SAID[it]?.containsMatchIn(y) == true } || q.label.isNotEmpty() && has(y, q.label)
    }

    /** Whether the laptop's user, who is only told [words], knows what a button does that says [label]. */
    fun tells(words: String, label: String) = risks(Button(listOf(words), real = true)).isNotEmpty() && numbers(words).containsAll(numbers(label)) && !(MORE on plain(label) && !(MORE on plain(words)))

    /** These words without what a clock or a counter changes in them. */
    fun still(s: String) = s.replace(CLOCK, " ").replace(Regex("\\s+"), " ").trim()
    /** The same to find something again that counts: "12 comments", a whole sentence with a number in it, or a row with a time and the number of
     *  new messages. "7" stays "7": it is a key. And "Room 101" is another room than "Room 102". */
    fun calm(s: String) = s.split(PIECES).filterNot { WHEN.matches(it) || NEW.matches(it) }.map { still(it.replace(if (long(it) > 4) NUMBER else COUNT, "")) }.filter(String::isNotEmpty).joinToString(" · ").ifEmpty { s }
    private val NEW = Regex("\\d{1,3}\\+?")
    private val COUNT = Regex("\\d[\\d.,]* ?%|(?<![\\d.,])\\d[\\d.,]* ?[KMB]?\\+? (?=(likes?|views?|comments?|replies|shares|reposts|followers|subscribers|viewers|watching|online|members|reviews|ratings|messages|notifications|unread|new|" +
        "vues|commentaires?|réponses|partages|abonnés|avis|aufrufe|kommentare?|antworten|abonnenten|mitglieder|nachrichten|bewertungen|maoni|wafuasi)(?!\\p{L}))", RegexOption.IGNORE_CASE)
    /** Whose chat this row is, whatever its newest message says. A row without a time is no chat. */
    fun first(s: String) = s.split(PIECES).filter { it.isNotBlank() && !STATE.matches(it) }.takeIf { it.size > 1 && it.any(WHEN::matches) }?.first()?.takeIf { w -> w.any(Char::isLetter) }
    private val STATE = only("unread|new|pinned|starred|selected|muted|draft", "non lus?|nouveau|épinglée?|brouillon", "ungelesen|neu|angeheftet|entwurf", "haijasomwa")

    // ---------- Boxes ----------

    private val SEARCHES = net("search\\p{L}*", "find(er)?", "filter\\p{L}*", "query", "omni(box|bar)", "urls?", "(web|internet) address", "(address|location) bar", "where to", "recherche[rz]?", "adresse web", "suchen?", "durchsuchen", "webadresse", "tafuta", "(gu)?shakisha")

    /** Enter in a box that says this of itself only looks something up or opens it, and sends nothing. */
    fun searches(words: String) = plain(words).let { SEARCHES on it && NETS.none { (_, net) -> net on it } }

    private val NO = only("no|no,? thanks|never|not now|skip|cancel", "non|non,? merci|jamais|pas maintenant|annuler", "oya", "hapana|ghairi", "nein|nein,? danke|nie|nicht jetzt|abbrechen")
    /** "Shall I save the password?" gets a yes or a no, and that is no password. "no1knows" and "Ntungamo2026" may well be one. */
    fun yesOrNo(answer: String) = plain(answer).let { OK.matches(it) || NO.matches(it) }
}
