package dev.blaise.leonis.remote

import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

/** Crockford base32, no padding; trailing bits are zero (port of host/src/relay/pairing.ts). */
object Base32 {
    const val ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

    fun encode(bytes: ByteArray): String {
        val out = StringBuilder((bytes.size * 8 + 4) / 5)
        var acc = 0
        var bits = 0
        for (b in bytes) {
            acc = (acc shl 8) or (b.toInt() and 0xff)
            bits += 8
            while (bits >= 5) {
                out.append(ALPHABET[(acc ushr (bits - 5)) and 31])
                bits -= 5
            }
            acc = acc and ((1 shl bits) - 1)
        }
        if (bits > 0) out.append(ALPHABET[(acc shl (5 - bits)) and 31])
        return out.toString()
    }

    /** Decodes upper-case, already normalised text; throws on a character outside the alphabet. */
    fun decode(text: String): ByteArray {
        val out = java.io.ByteArrayOutputStream(text.length * 5 / 8)
        var acc = 0
        var bits = 0
        for (ch in text) {
            val v = ALPHABET.indexOf(ch)
            require(v >= 0) { "not a pairing-code character: $ch" }
            acc = (acc shl 5) or v
            bits += 5
            if (bits >= 8) {
                out.write((acc ushr (bits - 8)) and 0xff)
                bits -= 8
            }
            acc = acc and ((1 shl bits) - 1)
        }
        return out.toByteArray()
    }
}

/** Lower-case hex (java.util.HexFormat needs Android API 34, so it is not used). */
object Hex {
    private const val DIGITS = "0123456789abcdef"

    fun encode(bytes: ByteArray): String {
        val out = StringBuilder(bytes.size * 2)
        for (b in bytes) {
            val v = b.toInt() and 0xff
            out.append(DIGITS[v ushr 4]).append(DIGITS[v and 15])
        }
        return out.toString()
    }

    fun decode(text: String): ByteArray {
        require(text.length % 2 == 0) { "odd hex length" }
        return ByteArray(text.length / 2) { i ->
            val hi = Character.digit(text[2 * i], 16)
            val lo = Character.digit(text[2 * i + 1], 16)
            require(hi >= 0 && lo >= 0) { "not hex" }
            ((hi shl 4) or lo).toByte()
        }
    }
}

/**
 * Pairing codes (S3 §9): `[0x01] ‖ codeKey(32) ‖ crc16-ccitt(first 33 bytes)`, 35 bytes, written
 * as 56 Crockford base32 chars and shown as the fixed label `LNS1` plus 14 groups of 4.
 */
object Pairing {
    const val VERSION = 0x01
    const val LABEL = "LNS1"
    const val CODE_CHARS = 56
    const val GROUPS = 14
    const val GROUP_CHARS = 4
    const val DEFAULT_SERVER = "https://ntfy.sh"

    sealed interface CodeResult {
        class Ok(val codeKey: ByteArray) : CodeResult {
            override fun toString() = "CodeResult.Ok(<code key>)"
        }
        data class Bad(val error: String) : CodeResult
    }

    sealed interface UriResult {
        class Ok(val codeKey: ByteArray, val compact: String, val server: String) : UriResult {
            override fun toString() = "UriResult.Ok(<code key>, server=$server)"
        }
        data class Bad(val error: String) : UriResult
    }

    /** CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no final xor. */
    fun crc16(bytes: ByteArray, from: Int = 0, to: Int = bytes.size): Int {
        var crc = 0xffff
        for (i in from until to) {
            crc = crc xor ((bytes[i].toInt() and 0xff) shl 8)
            repeat(8) {
                crc = if (crc and 0x8000 != 0) ((crc shl 1) xor 0x1021) and 0xffff else (crc shl 1) and 0xffff
            }
        }
        return crc
    }

    /** The 56-char compact code for a code key. */
    fun encodeCode(codeKey: ByteArray): String {
        require(codeKey.size == 32) { "a code key is 32 bytes" }
        val bytes = ByteArray(35)
        bytes[0] = VERSION.toByte()
        codeKey.copyInto(bytes, 1)
        val crc = crc16(bytes, 0, 33)
        bytes[33] = (crc ushr 8).toByte()
        bytes[34] = crc.toByte()
        return Base32.encode(bytes)
    }

    /** `LNS1 · XXXX-XXXX-…` */
    fun displayCode(compact: String): String = "$LABEL · " + compact.chunked(GROUP_CHARS).joinToString("-")

    private val PREFIX = Regex("^lns1(?:[\\s·-]+|(?=[0-9a-z]))", RegexOption.IGNORE_CASE)
    private val SEPARATORS = Regex("[\\s·-]")

    /**
     * Strips a leading `LNS1` (any case, optionally followed by spaces, dashes or `·`), then
     * upper-cases, drops separators and maps O→0, I/L→1. No length or CRC check: [parseCode] does
     * those. The pair screen's Paste uses this to fill the boxes.
     */
    fun normalize(input: String): String {
        val t = PREFIX.replaceFirst(input.trim(), "")
        return t.uppercase().replace(SEPARATORS, "").replace('O', '0').replace('I', '1').replace('L', '1')
    }

    /** Accepts the displayed form, the compact form, lower case, O for 0 and I/L for 1. */
    fun parseCode(input: String): CodeResult {
        val t = normalize(input)
        if (t.length != CODE_CHARS) return CodeResult.Bad("a pairing code has 56 characters (got ${t.length})")
        val bytes = try {
            Base32.decode(t)
        } catch (e: IllegalArgumentException) {
            return CodeResult.Bad(e.message ?: "not a pairing code")
        }
        if (bytes.size != 35 || bytes[0].toInt() != VERSION) return CodeResult.Bad("not a LEONIS pairing code (version)")
        val stored = ((bytes[33].toInt() and 0xff) shl 8) or (bytes[34].toInt() and 0xff)
        if (crc16(bytes, 0, 33) != stored) return CodeResult.Bad("pairing code has a typo (checksum)")
        return CodeResult.Ok(bytes.copyOfRange(1, 33))
    }

    private val HTTPS = Regex("^https://[^/\\s]+")

    /** Only https:// relay servers are accepted, everywhere (pairing link and the Advanced field). */
    fun isHttpsServer(server: String): Boolean = HTTPS.containsMatchIn(server)

    fun pairingUri(compact: String, server: String): String {
        require(isHttpsServer(server)) { "the relay server must be an https:// URL" }
        return "leonis://pair?c=$compact&s=" + encodeComponent(server)
    }

    fun parsePairingUri(uri: String): UriResult {
        val text = uri.trim()
        val schemeEnd = text.indexOf("://")
        if (schemeEnd < 0) return UriResult.Bad("not a pairing link")
        if (!text.substring(0, schemeEnd).equals("leonis", ignoreCase = true)) return UriResult.Bad("not a LEONIS pairing link")
        val rest = text.substring(schemeEnd + 3)
        val q = rest.indexOf('?')
        val host = (if (q < 0) rest else rest.substring(0, q)).trimEnd('/')
        if (!host.equals("pair", ignoreCase = true)) return UriResult.Bad("not a LEONIS pairing link")
        val params = HashMap<String, String>()
        if (q >= 0) {
            for (part in rest.substring(q + 1).substringBefore('#').split('&')) {
                if (part.isEmpty()) continue
                val eq = part.indexOf('=')
                val k = decodeComponent(if (eq < 0) part else part.substring(0, eq)) ?: continue
                val v = decodeComponent(if (eq < 0) "" else part.substring(eq + 1)) ?: return UriResult.Bad("not a pairing link")
                params.putIfAbsent(k, v)
            }
        }
        val server = params["s"] ?: ""
        if (!isHttpsServer(server)) return UriResult.Bad("the relay server must be an https:// URL")
        return when (val c = parseCode(params["c"] ?: "")) {
            is CodeResult.Bad -> UriResult.Bad(c.error)
            is CodeResult.Ok -> UriResult.Ok(c.codeKey, encodeCode(c.codeKey), server)
        }
    }

    /** Like JS encodeURIComponent (URLEncoder writes spaces as '+' and escapes a few more). */
    private fun encodeComponent(s: String): String =
        URLEncoder.encode(s, StandardCharsets.UTF_8).replace("+", "%20").replace("%21", "!")
            .replace("%27", "'").replace("%28", "(").replace("%29", ")").replace("%7E", "~")

    private fun decodeComponent(s: String): String? =
        try { URLDecoder.decode(s, StandardCharsets.UTF_8) } catch (e: IllegalArgumentException) { null }
}
