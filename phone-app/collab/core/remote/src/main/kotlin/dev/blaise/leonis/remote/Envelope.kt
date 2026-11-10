package dev.blaise.leonis.remote

/** 'H' is host → phone, 'P' is phone → host. */
object Dir {
    const val HOST = 'H'
    const val PHONE = 'P'
}

data class Header(
    val dir: Char,
    val deflated: Boolean,
    val seq: Long,
    val chunk: Int,
    val chunks: Int,
    val ts: Long,
    val ver: Int = 1,
)

class EnvelopeException(message: String) : Exception(message)

/**
 * One ntfy message body (S3 §9): `L1` + base64url(no padding) of
 * `ver(1)=1 ‖ dir(1) 'H'|'P' ‖ flags(1, bit0 deflated) ‖ seq(8 BE) ‖ chunk(1) ‖ chunks(1) ‖ ts(6 BE ms)
 * ‖ nonce(12) ‖ AES-256-GCM ciphertext ‖ tag(16)`. The 19 header bytes are the AAD.
 */
object Envelope {
    const val HEADER_BYTES = 19
    const val NONCE_BYTES = 12
    const val TAG_BYTES = 16
    const val PREFIX = "L1"

    fun encodeHeader(h: Header): ByteArray {
        val b = ByteArray(HEADER_BYTES)
        b[0] = 1
        b[1] = h.dir.code.toByte()
        b[2] = if (h.deflated) 1 else 0
        for (i in 0 until 8) b[3 + i] = (h.seq ushr (8 * (7 - i))).toByte()
        b[11] = h.chunk.toByte()
        b[12] = h.chunks.toByte()
        for (i in 0 until 6) b[13 + i] = (h.ts ushr (8 * (5 - i))).toByte()
        return b
    }

    fun decodeHeader(b: ByteArray): Header {
        if (b.size < HEADER_BYTES) throw EnvelopeException("short envelope")
        if (b[0].toInt() != 1) throw EnvelopeException("unknown envelope version ${b[0]}")
        val dir = (b[1].toInt() and 0xff).toChar()
        if (dir != Dir.HOST && dir != Dir.PHONE) throw EnvelopeException("bad direction")
        var seq = 0L
        for (i in 0 until 8) seq = (seq shl 8) or (b[3 + i].toLong() and 0xff)
        var ts = 0L
        for (i in 0 until 6) ts = (ts shl 8) or (b[13 + i].toLong() and 0xff)
        return Header(dir, (b[2].toInt() and 1) == 1, seq, b[11].toInt() and 0xff, b[12].toInt() and 0xff, ts)
    }

    fun seal(h: Header, piece: ByteArray, key: ByteArray, nonce: ByteArray): String {
        require(nonce.size == NONCE_BYTES) { "nonce must be 12 bytes" }
        val aad = encodeHeader(h)
        val ct = RelayCrypto.sealGcm(key, nonce, aad, piece)
        return PREFIX + RelayCrypto.b64url(aad + nonce + ct)
    }

    class Opened(val header: Header, val piece: ByteArray)

    /** Throws on anything that is not an envelope sealed under `key`. */
    fun open(body: String, key: ByteArray): Opened {
        if (!body.startsWith(PREFIX)) throw EnvelopeException("not a LEONIS envelope")
        val raw = try { RelayCrypto.unb64url(body.substring(PREFIX.length).trim()) } catch (e: IllegalArgumentException) {
            throw EnvelopeException("not base64url")
        }
        if (raw.size < HEADER_BYTES + NONCE_BYTES + TAG_BYTES) throw EnvelopeException("short envelope")
        val header = decodeHeader(raw)
        val aad = raw.copyOfRange(0, HEADER_BYTES)
        val nonce = raw.copyOfRange(HEADER_BYTES, HEADER_BYTES + NONCE_BYTES)
        val sealed = raw.copyOfRange(HEADER_BYTES + NONCE_BYTES, raw.size)
        val piece = try { RelayCrypto.openGcm(key, nonce, aad, sealed) } catch (e: Exception) {
            throw EnvelopeException("does not decrypt")
        }
        return Opened(header, piece)
    }
}
