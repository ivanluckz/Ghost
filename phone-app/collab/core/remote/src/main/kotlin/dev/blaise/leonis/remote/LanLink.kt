package dev.blaise.leonis.remote

import java.security.SecureRandom

/**
 * The direct LAN link's wire format (v2 P6; host/src/relay/lan.ts). Frames are a 4-byte
 * big-endian length + payload; a zero-length frame is a keepalive.
 *   host → phone on connect:  `LNH1` ‖ hostNonce(16)
 *   phone → host, first:      `LNP1` ‖ phoneNonce(16) ‖ envelope(lan_auth)
 *   then both ways:           envelope
 * An envelope is the relay's `L1…` body as UTF-8, always a single chunk, under per-connection keys
 * HKDF(session key, salt = hostNonce ‖ phoneNonce, "lan h2p" | "lan p2h").
 */
object LanWire {
    val HOST_MAGIC = "LNH1".toByteArray()
    val PHONE_MAGIC = "LNP1".toByteArray()
    const val NONCE = 16
    const val MAX_FRAME = 16 shl 20
    /** Above this a payload goes raw: receivers inflate at most 1 MiB. */
    const val DEFLATE_LIMIT = 512 shl 10

    fun frame(payload: ByteArray): ByteArray {
        val out = ByteArray(4 + payload.size)
        val n = payload.size
        out[0] = (n ushr 24).toByte(); out[1] = (n ushr 16).toByte(); out[2] = (n ushr 8).toByte(); out[3] = n.toByte()
        payload.copyInto(out, 4)
        return out
    }

    /** Per-connection keys (only the AES keys; the topics stay empty). */
    fun lanKeys(session: DirectionKeys, hostNonce: ByteArray, phoneNonce: ByteArray): DirectionKeys {
        val salt = hostNonce + phoneNonce
        return DirectionKeys("", "", RelayCrypto.hkdf(session.keyH2P, "lan h2p", 32, salt), RelayCrypto.hkdf(session.keyP2H, "lan p2h", 32, salt))
    }

    fun seal(json: String, dir: Char, seq: Long, ts: Long, key: ByteArray, nonce: ByteArray? = null, random: SecureRandom = RelayCrypto.random): String {
        val raw = json.toByteArray(Charsets.UTF_8)
        val p = if (raw.size > DEFLATE_LIMIT) Packed(false, raw) else Chunker.pack(json)
        val n = nonce ?: ByteArray(Envelope.NONCE_BYTES).also { random.nextBytes(it) }
        return Envelope.seal(Header(dir, p.deflated, seq, 0, 1, ts), p.payload, key, n)
    }

    /** The phone's first frame's payload: magic, nonce and the sealed `lan_auth`. */
    fun authPayload(phoneNonce: ByteArray, sealedAuth: String): ByteArray = PHONE_MAGIC + phoneNonce + sealedAuth.toByteArray(Charsets.UTF_8)

    /** The host's nonce from its first frame, or null when it is not a LEONIS host. */
    fun hostNonce(payload: ByteArray): ByteArray? =
        if (payload.size == HOST_MAGIC.size + NONCE && payload.copyOfRange(0, 4).contentEquals(HOST_MAGIC)) payload.copyOfRange(4, 4 + NONCE) else null
}

class FrameTooLarge(n: Long) : java.io.IOException("frame of $n bytes is over the limit")

/** Incremental frame decoder: `push` returns the complete payloads (keepalives as empty arrays). */
class FrameReader(private val max: Int = LanWire.MAX_FRAME) {
    private var buf = ByteArray(0)

    fun push(chunk: ByteArray, len: Int = chunk.size): List<ByteArray> {
        buf += chunk.copyOfRange(0, len)
        val out = ArrayList<ByteArray>()
        while (buf.size >= 4) {
            val n = ((buf[0].toLong() and 0xff) shl 24) or ((buf[1].toLong() and 0xff) shl 16) or ((buf[2].toLong() and 0xff) shl 8) or (buf[3].toLong() and 0xff)
            if (n > max) throw FrameTooLarge(n)
            if (buf.size < 4 + n) break
            out.add(buf.copyOfRange(4, 4 + n.toInt()))
            buf = buf.copyOfRange(4 + n.toInt(), buf.size)
        }
        return out
    }

    val buffered: Int get() = buf.size
}

enum class Link { LAN, NTFY, NONE }

/** The same rule as the host's `selectLink`: LAN when up, else ntfy; device messages LAN-only unless allowed. */
object LinkSelector {
    fun select(lanUp: Boolean, relayUp: Boolean, deviceOnly: Boolean = false, relayAllowed: Boolean = false): Link = when {
        lanUp -> Link.LAN
        deviceOnly && !relayAllowed -> Link.NONE
        relayUp -> Link.NTFY
        else -> Link.NONE
    }
}

/** What a device command produced. */
data class DeviceOutcome(val ok: Boolean, val data: kotlinx.serialization.json.JsonElement? = null, val error: String? = null)

/** Runs host `device_command`s on the phone (the next phase plugs real ones in). */
fun interface DeviceCommandHandler {
    fun handle(cmd: String, args: kotlinx.serialization.json.JsonObject): DeviceOutcome
}

/** Until the next phase: every command is answered "unsupported". */
object UnsupportedDeviceHandler : DeviceCommandHandler {
    override fun handle(cmd: String, args: kotlinx.serialization.json.JsonObject) = DeviceOutcome(false, error = "unsupported: $cmd")
}

/** What the engine needs from the LAN client (a fake in tests; [LanClient] in the app). */
interface LanConnector {
    val connected: Boolean
    /** A `lan_hello` arrived: connect to the first reachable address (no-op when already on this epoch). */
    fun offer(addrs: List<String>, port: Int, epoch: Long)
    /** Seal and write one message; false when not connected. */
    fun send(json: String): Boolean
    fun close()
}
