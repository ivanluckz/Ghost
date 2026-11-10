package dev.blaise.mochi.brain

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

/** When Mochi must ask "Shall I?" even if the model forgot to (design §5: the same rules as the PC's phone control). */
object Risk {
    /** Taps that look irreversible or that speak for the person (Ghost's list). */
    val RISKY = Regex("\\b(buy|pay|purchase|check ?out|place (your )?order|book now|send|post|publish|reply|delete|remove|uninstall|call|transfer|subscribe)\\b", RegexOption.IGNORE_CASE)

    /** Banking, payments, wallets, crypto and password managers (the PC's list, host/src/tools/phone/index.ts). */
    private val SENSITIVE = Regex("bank|banking|finance|paypal|venmo|revolut|transferwise|\\bwise\\b|monzo|n26|number26|cash\\.?app|squareup|zelle|chase|wellsfargo|citi(bank|mobile)?\\b|barclays|hsbc|santander|sparkasse|commerzbank|comdirect|\\bdkb\\b|\\bing\\b|coinbase|binance|kraken|crypto|metamask|trustwallet|wallet|spay|samsungpay|mpesa|momo|mobilemoney|bitwarden|1password|onepassword|lastpass|keepass|dashlane|nordpass|proton\\.pass|enpass|authenticator|authy", RegexOption.IGNORE_CASE)

    /** The system Settings and the permission controller, where accessibility and permissions live. */
    private val SETTINGS = Regex("^(com\\.android\\.settings|com\\.samsung\\.android\\.settings|com\\.google\\.android\\.settings\\.intelligence|com\\.android\\.permissioncontroller|com\\.google\\.android\\.permissioncontroller)(\\.|$)")

    /** Text that looks like a key, token or one-time code being typed somewhere. */
    private val SECRET = Regex("\\b(sk-[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{30,}|gh[pousr]_[A-Za-z0-9]{30,}|xox[abpr]-[A-Za-z0-9-]{10,}|[A-Za-z0-9_-]{40,})\\b")

    private val SCREEN_TOOLS = setOf("tap", "type", "swipe")
    private val ALWAYS = setOf("call_contact", "send_message")

    /**
     * [resolvedLabel] is what a tap will really hit, read from the last screen text; a tap whose
     * target cannot be named is asked about, because Mochi cannot tell what it will do.
     */
    fun needsApproval(toolName: String, args: JsonObject, foregroundPkg: String?, resolvedLabel: String? = null): Boolean {
        if (toolName in ALWAYS) return true
        if (toolName !in SCREEN_TOOLS) return false
        if (foregroundPkg != null && isSensitive(foregroundPkg)) return true
        val typed = args["text"]?.jsonPrimitive?.contentOrNull
        if (toolName == "type") return typed != null && SECRET.containsMatchIn(typed)
        if (toolName == "swipe") return false
        val label = resolvedLabel ?: typed ?: return true
        return RISKY.containsMatchIn(label)
    }

    fun isSensitive(pkg: String): Boolean = SETTINGS.containsMatchIn(pkg) || SENSITIVE.containsMatchIn(pkg)
}
