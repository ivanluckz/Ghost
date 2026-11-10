package dev.blaise.leonis.remote

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

/*
 * The phone ↔ host app protocol (S3 §9), matching contracts/relay-message.schema.json and
 * host/src/relay/messages.ts. The discriminator field is `type`. Optional fields are omitted
 * when null (zod's `.optional()` refuses null), and defaults are always written.
 */

@Serializable
enum class Mode {
    @SerialName("plan") PLAN,
    @SerialName("ask") ASK,
    @SerialName("auto") AUTO,
}

@Serializable
enum class Risk { SAFE, CONFIRM, DANGEROUS }

@Serializable
enum class ErrorKind {
    @SerialName("privacy") PRIVACY,
    @SerialName("busy") BUSY,
    @SerialName("expired") EXPIRED,
    @SerialName("rate_limit") RATE_LIMIT,
    @SerialName("budget") BUDGET,
    @SerialName("parse") PARSE,
    @SerialName("other") OTHER,
}

@Serializable
enum class AlertLevel {
    @SerialName("info") INFO,
    @SerialName("warn") WARN,
    @SerialName("action") ACTION,
}

@Serializable
enum class Origin {
    @SerialName("user") USER,
    @SerialName("phone") PHONE,
}

@Serializable
data class RelayAlert(
    val id: String,
    val level: AlertLevel,
    val title: String,
    val body: String,
    val createdAt: String,
    val source: String? = null,
    @SerialName("private") val isPrivate: Boolean? = null,
)

@Serializable
data class ConversationSummary(val id: String, val title: String? = null, val updatedAt: String, val origin: Origin)

@Serializable
data class ToolCallView(val id: String, val name: String, val args: String)

@Serializable
data class HostBudget(val remaining: Int)

/** Phone → host. */
@Serializable
sealed class PhoneMessage {
    @Serializable @SerialName("hello")
    data class Hello(val device: String, val appVersion: String, val pub: String, val ts: Long) : PhoneMessage()

    @Serializable @SerialName("bye")
    data object Bye : PhoneMessage()

    @Serializable @SerialName("request")
    data class Request(
        val id: String,
        val text: String,
        val conversationId: String? = null,
        val mode: Mode? = null,
        @SerialName("private") val isPrivate: Boolean = true,
    ) : PhoneMessage() {
        override fun toString() = "Request(id=$id, <text>, mode=$mode, private=$isPrivate)"
    }

    @Serializable @SerialName("confirm_response")
    data class ConfirmResponse(val id: String, val callId: String, val approved: Boolean) : PhoneMessage()

    @Serializable @SerialName("cancel")
    data class Cancel(val id: String) : PhoneMessage()

    @Serializable @SerialName("sync")
    data object Sync : PhoneMessage()

    /** `alertId` is an alert id, or `all`. */
    @Serializable @SerialName("seen")
    data class Seen(val alertId: String) : PhoneMessage()

    /** v2 P6: the first message on a LAN connection (sealed under the per-connection key). */
    @Serializable @SerialName("lan_auth")
    data class LanAuth(val device: String) : PhoneMessage()

    /** v2 P6: the answer to a [HostMessage.DeviceCommand]. */
    @Serializable @SerialName("device_result")
    data class DeviceResult(val id: String, val ok: Boolean, val data: JsonElement? = null, val error: String? = null) : PhoneMessage()
}

/** Host → phone. */
@Serializable
sealed class HostMessage {
    @Serializable @SerialName("welcome")
    data class Welcome(val host: String, val accepted: Boolean, val pub: String? = null, val hostTime: Long) : HostMessage()

    @Serializable @SerialName("confirm_request")
    data class ConfirmRequest(
        val id: String,
        val call: ToolCallView,
        val risk: Risk,
        val preview: String? = null,
        val description: String,
        val truncated: Boolean,
        /** S7: why the desktop asks (an automatic-mode rule or the private-data check). Older hosts send none. */
        val why: String? = null,
    ) : HostMessage()

    @Serializable @SerialName("working")
    data class Working(val id: String, val tools: Int) : HostMessage()

    @Serializable @SerialName("done")
    data class Done(
        val id: String,
        val text: String,
        val conversationId: String,
        val mode: Mode,
        val stopped: String? = null,
        val models: List<String>,
    ) : HostMessage() {
        override fun toString() = "Done(id=$id, <text>, mode=$mode)"
    }

    @Serializable @SerialName("error")
    data class Error(val id: String? = null, val kind: ErrorKind, val message: String) : HostMessage()

    @Serializable @SerialName("alerts")
    data class Alerts(val items: List<RelayAlert>) : HostMessage()

    @Serializable @SerialName("sync_result")
    data class SyncResult(
        val alerts: List<RelayAlert>,
        val conversations: List<ConversationSummary>,
        val budget: HostBudget,
        val hostTime: Long,
    ) : HostMessage()

    /** v2 P6, over ntfy: where the desktop's LAN link listens. */
    @Serializable @SerialName("lan_hello")
    data class LanHello(val addrs: List<String>, val port: Int, val epoch: Long) : HostMessage()

    /** v2 P6: the host's answer to a good `lan_auth`. */
    @Serializable @SerialName("lan_ready")
    data class LanReady(val host: String, val hostTime: Long) : HostMessage()

    /** v2 P6: a phone-control request (LAN only, unless the desktop flagged a tiny one). */
    @Serializable @SerialName("device_command")
    data class DeviceCommand(val id: String, val cmd: String, val args: JsonObject = JsonObject(emptyMap())) : HostMessage()
}

object RelayJson {
    val json = Json {
        classDiscriminator = "type"
        ignoreUnknownKeys = true
        encodeDefaults = true
        explicitNulls = false
    }

    fun encode(m: PhoneMessage): String = json.encodeToString(PhoneMessage.serializer(), m)
    fun encodeHost(m: HostMessage): String = json.encodeToString(HostMessage.serializer(), m)

    /** Null for anything that does not match the host protocol. */
    fun decodeHost(e: JsonElement): HostMessage? =
        try { json.decodeFromJsonElement(HostMessage.serializer(), e) } catch (x: Exception) { null }

    fun decodePhone(e: JsonElement): PhoneMessage? =
        try { json.decodeFromJsonElement(PhoneMessage.serializer(), e) } catch (x: Exception) { null }
}

/** One line of ntfy's `/json` stream. Only `event == "message"` carries a body. */
@Serializable
data class NtfyEvent(
    val id: String = "",
    val time: Long = 0,
    val event: String = "",
    val topic: String = "",
    val message: String? = null,
) {
    override fun toString() = "NtfyEvent(id=$id, event=$event, topic=${Redact.topic(topic)})"

    companion object {
        fun parse(line: String): NtfyEvent? {
            if (line.isBlank()) return null
            return try { RelayJson.json.decodeFromString(serializer(), line) } catch (e: Exception) { null }
        }
    }
}
