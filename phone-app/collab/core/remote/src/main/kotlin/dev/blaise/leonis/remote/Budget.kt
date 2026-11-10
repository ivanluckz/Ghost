package dev.blaise.leonis.remote

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.int
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/**
 * What a phone publish may cost. Every ntfy publish (every chunk) counts as one message.
 * `reserve` is how many messages must remain after it, so the essential ones still get out.
 */
enum class Priority(val reserve: Int) {
    /** confirm_response, cancel, hello, bye: always sent while anything remains. */
    ESSENTIAL(0),
    /** request: leaves 2 for answering an approval. */
    REQUEST(2),
    /** sync, seen: leaves 4. */
    BACKGROUND(4),
}

/** The phone's own count per UTC day, plus the server's truth when known. Persisted. */
@Serializable
data class BudgetState(
    val day: Long = -1,
    val used: Int = 0,
    val serverRemaining: Int? = null,
    val serverCheckedAt: Long = 0,
    val usedAtCheck: Int = 0,
)

/**
 * The phone side of the ntfy budget (S3 §9 "Budget"). The host keeps 70 of ntfy's 250/IP/day for
 * the phone when they share an IP, so the phone's own daily limit is 70. Whenever ntfy's
 * `/v1/account` `stats.messages_remaining` is known (checked at most every 10 min, before a
 * request) the effective remaining is `min(serverRemaining − sentSinceCheck, 70 − usedToday)`,
 * floored at 0; the local count fills the gaps between checks.
 */
object Budget {
    const val DAILY = 70
    const val SERVER_CHECK_MS = 10 * 60_000L
    private const val DAY_MS = 86_400_000L

    fun utcDay(now: Long) = Math.floorDiv(now, DAY_MS)

    fun usedToday(s: BudgetState, now: Long) = if (s.day == utcDay(now)) s.used else 0

    fun remaining(s: BudgetState, now: Long): Int {
        val local = DAILY - usedToday(s, now)
        val server = s.serverRemaining
        val effective = if (server != null && utcDay(s.serverCheckedAt) == utcDay(now)) {
            minOf(local, server - (usedToday(s, now) - s.usedAtCheck))
        } else local
        return maxOf(0, effective)
    }

    fun admit(s: BudgetState, priority: Priority, chunks: Int, now: Long): Boolean =
        chunks <= remaining(s, now) - priority.reserve

    fun record(s: BudgetState, chunks: Int, now: Long): BudgetState {
        val day = utcDay(now)
        return if (s.day == day) s.copy(used = s.used + chunks) else s.copy(day = day, used = chunks, usedAtCheck = 0)
    }

    fun needsServerCheck(s: BudgetState, now: Long) = now - s.serverCheckedAt >= SERVER_CHECK_MS

    /** A server check; `remaining` null records a failed check (so it is not retried at once). */
    fun withServer(s: BudgetState, remaining: Int?, now: Long): BudgetState {
        val day = utcDay(now)
        val base = if (s.day == day) s else s.copy(day = day, used = 0)
        return if (remaining == null) base.copy(serverCheckedAt = now)
        else base.copy(serverRemaining = remaining, serverCheckedAt = now, usedAtCheck = base.used)
    }

    /** `stats.messages_remaining` from ntfy's `GET /v1/account`, or null. */
    fun parseAccount(json: String): Int? = try {
        RelayJson.json.parseToJsonElement(json).jsonObject["stats"]?.jsonObject?.get("messages_remaining")?.jsonPrimitive?.intOrNull
    } catch (e: Exception) {
        null
    }
}
