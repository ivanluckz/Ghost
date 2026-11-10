package dev.blaise.leonis.remote

import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.JsonElement

enum class Reject { DECRYPT, DIRECTION, OLD_SEQ, CLOCK, DUPLICATE, SHAPE }

/** An incomplete message: the chunks seen so far under one seq. */
class Partial(val started: Long, val chunks: Int, val deflated: Boolean, val ts: Long, val pieces: Map<Int, ByteArray>)

/**
 * Everything the guard remembers, as an immutable value so [RemoteSession] stays a pure reducer.
 * Only `lastCompletedSeq` is persisted; partial messages are memory only.
 */
data class GuardState(
    val lastCompletedSeq: Long = 0,
    val partial: Map<Long, Partial> = emptyMap(),
    val rejected: Map<Reject, Int> = emptyMap(),
)

sealed interface GuardResult {
    /** A complete message, handed on only once every chunk is in. `header.ts` is the first chunk's. */
    class Received(val message: JsonElement, val header: Header) : GuardResult
    data class Rejected(val reason: Reject) : GuardResult
    data object Pending : GuardResult
}

/**
 * The inbound side of the relay (S3 §9; the same logic as host/src/relay/replay.ts). A chunk is
 * accepted only if it decrypts under the inbound key of the current state, its `dir` is the
 * peer's, its seq is above `lastCompletedSeq`, `|ts − now| ≤ 13 h`, and it is no duplicate.
 * Incomplete messages expire after 2 min. Decrypt failures are counted and otherwise ignored.
 * The phone always requires rising seqs from the host (the host relaxes that only while pairing).
 */
object ReplayGuard {
    const val MAX_SKEW_MS = 13 * 3_600_000L
    const val REASSEMBLY_MS = 2 * 60_000L

    fun expire(state: GuardState, now: Long): GuardState {
        val kept = state.partial.filterValues { now - it.started <= REASSEMBLY_MS }
        return if (kept.size == state.partial.size) state else state.copy(partial = kept)
    }

    /** One ntfy body in; the new guard state and a complete message, the reason it was dropped, or Pending. */
    fun accept(state0: GuardState, peer: Char, key: ByteArray?, body: String, now: Long): Pair<GuardState, GuardResult> {
        val state = expire(state0, now)
        fun no(r: Reject) = state.copy(rejected = state.rejected + (r to (state.rejected[r] ?: 0) + 1)) to GuardResult.Rejected(r)
        if (key == null) return no(Reject.DECRYPT)
        val opened = try { Envelope.open(body, key) } catch (e: EnvelopeException) { return no(Reject.DECRYPT) }
        val h = opened.header
        if (h.dir != peer) return no(Reject.DIRECTION)
        if (h.seq <= state.lastCompletedSeq) return no(Reject.OLD_SEQ)
        if (Math.abs(h.ts - now) > MAX_SKEW_MS) return no(Reject.CLOCK)
        if (h.chunks < 1 || h.chunks > Chunker.MAX_CHUNKS || h.chunk >= h.chunks) return no(Reject.SHAPE)
        val p = state.partial[h.seq] ?: Partial(now, h.chunks, h.deflated, h.ts, emptyMap())
        if (p.chunks != h.chunks || p.deflated != h.deflated) return no(Reject.SHAPE)
        if (p.pieces.containsKey(h.chunk)) return no(Reject.DUPLICATE)
        val pieces = p.pieces + (h.chunk to opened.piece)
        if (pieces.size < p.chunks) {
            return state.copy(partial = state.partial + (h.seq to Partial(p.started, p.chunks, p.deflated, p.ts, pieces))) to GuardResult.Pending
        }
        val rest = state.partial - h.seq
        val out = java.io.ByteArrayOutputStream()
        for (i in 0 until p.chunks) out.write(pieces.getValue(i))
        val message = try {
            RelayJson.json.parseToJsonElement(Chunker.unpack(out.toByteArray(), p.deflated))
        } catch (e: Exception) {
            if (e !is java.util.zip.DataFormatException && e !is SerializationException && e !is IllegalArgumentException) throw e
            val s = state.copy(partial = rest)
            return s.copy(rejected = s.rejected + (Reject.SHAPE to (s.rejected[Reject.SHAPE] ?: 0) + 1)) to GuardResult.Rejected(Reject.SHAPE)
        }
        return state.copy(lastCompletedSeq = h.seq, partial = rest) to GuardResult.Received(message, h.copy(ts = p.ts))
    }
}
