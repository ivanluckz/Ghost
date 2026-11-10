package dev.blaise.leonis.remote

import java.io.ByteArrayOutputStream
import java.security.SecureRandom
import java.util.zip.DataFormatException
import java.util.zip.Deflater
import java.util.zip.Inflater

/** A logical message ready to seal: the UTF-8 JSON, raw-deflated when that is smaller. */
class Packed(val deflated: Boolean, val payload: ByteArray)

class TooLarge(val chunks: Int) : Exception("message needs $chunks chunks (max ${Chunker.MAX_CHUNKS})")

/**
 * Logical messages ↔ envelopes (port of host/src/relay/chunk.ts). Pieces are ≤ 2,860 bytes, so a
 * full body is 3,878 chars, under ntfy's 4,096; at most 16 chunks share one seq.
 */
object Chunker {
    const val PIECE_BYTES = 2860
    const val MAX_CHUNKS = 16
    const val MAX_INFLATED = 1 shl 20

    fun deflateRaw(input: ByteArray): ByteArray {
        val d = Deflater(Deflater.DEFAULT_COMPRESSION, true)
        try {
            d.setInput(input)
            d.finish()
            val out = ByteArrayOutputStream(input.size / 2 + 64)
            val buf = ByteArray(8192)
            while (!d.finished()) {
                val n = d.deflate(buf)
                out.write(buf, 0, n)
            }
            return out.toByteArray()
        } finally {
            d.end()
        }
    }

    /** Raw inflate, refusing more than [max] bytes and truncated streams. */
    fun inflateRaw(input: ByteArray, max: Int = MAX_INFLATED): ByteArray {
        val inf = Inflater(true)
        try {
            // nowrap needs one extra "dummy" input byte (java.util.zip.Inflater docs).
            inf.setInput(input + byteArrayOf(0))
            val out = ByteArrayOutputStream(input.size * 3 + 64)
            val buf = ByteArray(8192)
            while (!inf.finished()) {
                val n = inf.inflate(buf)
                // All input is supplied up front, so no output without the end means a truncated stream.
                if (n == 0 && !inf.finished()) throw DataFormatException("truncated deflate stream")
                out.write(buf, 0, n)
                if (out.size() > max) throw DataFormatException("inflated message too large")
            }
            return out.toByteArray()
        } finally {
            inf.end()
        }
    }

    /** The phone deflates only when that is smaller, like the host. */
    fun pack(json: String): Packed {
        val raw = json.toByteArray(Charsets.UTF_8)
        val z = deflateRaw(raw)
        return if (z.size < raw.size) Packed(true, z) else Packed(false, raw)
    }

    /** Throws on a bad deflate stream. */
    fun unpack(payload: ByteArray, deflated: Boolean): String =
        String(if (deflated) inflateRaw(payload) else payload, Charsets.UTF_8)

    fun chunkCount(p: Packed): Int = maxOf(1, (p.payload.size + PIECE_BYTES - 1) / PIECE_BYTES)
    fun chunkCount(json: String): Int = chunkCount(pack(json))

    /** Seals a packed payload into bodies; `nonces` makes it deterministic (test vectors). */
    fun sealPayload(
        p: Packed, dir: Char, seq: Long, ts: Long, key: ByteArray,
        nonces: List<ByteArray>? = null, random: SecureRandom = RelayCrypto.random,
    ): List<String> {
        val n = chunkCount(p)
        if (n > MAX_CHUNKS) throw TooLarge(n)
        return (0 until n).map { i ->
            val piece = p.payload.copyOfRange(i * PIECE_BYTES, minOf(p.payload.size, (i + 1) * PIECE_BYTES))
            val nonce = nonces?.get(i) ?: ByteArray(Envelope.NONCE_BYTES).also { random.nextBytes(it) }
            Envelope.seal(Header(dir, p.deflated, seq, i, n, ts), piece, key, nonce)
        }
    }
}
