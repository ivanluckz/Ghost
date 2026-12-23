package com.ghostprime.connector

/**
 * Whether what the AI asks for is nobody else's business: a password, a PIN, a code that was sent to you or that opens something. Then you
 * type dots. Anything else has to be seen while it is typed: an address written blind comes out wrong. In the languages of [Spoken].
 */
internal fun asksSecret(question: String) = SECRET.containsMatchIn(question.replace(PLAIN, " "))

/** And of these a whole password. The AI only has to type it, so it never gets to see it ([Known.answered]); a code it can need digit by digit. */
internal fun asksPassword(question: String) = PASSWORD.containsMatchIn(question)

/** Codes that anybody may read. They are taken out first, and any other counts as a secret: rather dots too often than a secret in plain sight. */
private val PLAIN = run {
    val what = "(post(al)?|zip|area|country|dial+ing|qr|bar|promo(tion(al)?)?|discount|coupon|voucher|referral|colou?r|source|dress|error|tracking|order|product|" +
        "booking|reservation|reference|flight|airport|course|class|meeting|branch|sort|swift|ussd|momo( ?pay)?|merchant|shop|agent)"
    Regex(listOf(
        "$what(['’]s)?[- ]?codes?|codes? (of|for) (the|this|that|your) $what",
        "codes?[- ](postal|postaux|promo|qr|barres?|couleur|source|ussd|momo|marchand|pays|de (réduction|suivi|réservation)|du (pays|produit|magasin|marchand))",
        "(rabatt|gutschein|aktions|strich|farb|quell|länder|fehler|buchungs|produkt|händler)-?codes?",
        "msimbo (\\p{L}+ )?wa (posta|qr|ussd|nchi|ofa|punguzo|bidhaa|duka|wakala)",
        "kode (\\p{L}+ )?(ya (qr|ussd|momo)|y['’](iposita|igihugu|umucuruzi|iduka)|yo kwishyura\\p{L}*)"
    ).joinToString("|"), RegexOption.IGNORE_CASE)
}

private val PASSWORDS = listOf(
    "pass ?(word|phrase)",
    "mots? de passe",
    "passw[oö]rt|kennw[oö]rt",
    "neno\\s*(\\p{L}+\\s+){0,2}siri|nywila",
    "(ijambo|amagambo)\\s*(\\p{L}+\\s+)?(\\p{L}{1,3}['’]?)?i?banga"
)
private val PASSWORD = Regex(PASSWORDS.joinToString("|"), RegexOption.IGNORE_CASE)
private val SECRET = Regex((PASSWORDS + listOf(
    "(?<!\\p{L})([mt]?pins?|puk|t?otps?|cvv2?|cvc2?|mdp|(?-i:TAN))(?!\\p{L})", // words of their own: "shopping" has a pin in it too
    "codes?(?!\\p{L})|(?<!\\p{L})(kode|msimbo)(?!\\p{L})", // the first also at the end of a longer word: "Bestätigungscode"
    "(recovery|seed|secret) phrase|(api|secret|private|wi-?fi) key",
    "cryptogramme|clé (du |de la )?wi-?fi",
    "geheim(zahl|nummer)|prüfnummer|(wlan|wi-?fi)[- ]?schlüssel",
    "(namba|nambari)\\s+(\\p{L}+\\s+){1,2}siri|kodi ya (siri|usalama|uthibitish\\p{L}*)", // "kodi" alone is the rent
    "umubare\\s*(\\p{L}+\\s+)?(\\p{L}{1,3}['’]?)?i?banga"
)).joinToString("|"), RegexOption.IGNORE_CASE)
