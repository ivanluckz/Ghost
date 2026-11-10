package dev.blaise.leonis.remote

import kotlinx.serialization.Serializable
import kotlinx.serialization.Transient

enum class Phase { UNPAIRED, PAIRING, PAIRED, REJECTED, EXPIRED }

/** Memory only, dropped on `welcome`: the code key and the ephemeral private key never touch disk. */
class PairingSecrets(val codeKey: ByteArray, val ephemeral: Ephemeral, val keys: DirectionKeys, val startedAt: Long) {
    override fun toString() = "PairingSecrets(<secret>, startedAt=$startedAt)"
}

enum class ItemStatus { SENT_WAITING, WORKING, ANSWERED, ERROR, NOT_SENT }

/** One phone request and what became of it. */
data class ChatItem(
    val requestId: String,
    val conversationId: String?,
    val text: String,
    val isPrivate: Boolean,
    val mode: Mode?,
    val status: ItemStatus,
    val sentAt: Long,
    val answer: String? = null,
    val answerMode: Mode? = null,
    val models: List<String> = emptyList(),
    val stopped: String? = null,
    val tools: Int = 0,
    val errorKind: ErrorKind? = null,
    val errorText: String? = null,
    /** A privacy refusal: the UI offers a one-tap "Send as PUBLIC". */
    val offerPublic: Boolean = false,
    val cancelling: Boolean = false,
) {
    override fun toString() = "ChatItem(id=$requestId, status=$status, <text>)"
}

/** A pending `confirm_request`. DANGEROUS needs a second tap, enabled at `armedUntil`. */
data class Approval(
    val requestId: String,
    val callId: String,
    val name: String,
    val args: String,
    val risk: Risk,
    val preview: String?,
    val description: String,
    val truncated: Boolean,
    val receivedAt: Long,
    val armedUntil: Long? = null,
) {
    /** A truncated call can only be denied here; it is approved on the desktop. */
    val canAllow: Boolean get() = !truncated
    val awaitingSecondTap: Boolean get() = armedUntil != null
    val tag: String get() = "approval:$requestId:$callId"
    override fun toString() = "Approval(id=$requestId, call=$callId, $name, $risk, truncated=$truncated)"
}

enum class Channel { ALERTS, APPROVALS }

/** An approval notification offers Deny only (`denyOnly`); Allow always happens in the app. */
data class PhoneNotification(
    val tag: String,
    val channel: Channel,
    val title: String,
    val text: String,
    val requestId: String? = null,
    val callId: String? = null,
    val denyOnly: Boolean = false,
) {
    override fun toString() = "PhoneNotification(tag=$tag, $channel)"
}

/** What survives a restart. The session keys are wrapped by the app's KeyVault, never written here. */
@Serializable
data class Persisted(
    val server: String = Pairing.DEFAULT_SERVER,
    @Transient val session: DirectionKeys? = null,
    val outSeq: Long = 0,
    val inSeq: Long = 0,
    val since: String? = null,
    val skewMs: Long = 0,
    val privacy: Map<String, Boolean> = emptyMap(),
    val modes: Map<String, Mode> = emptyMap(),
    val budget: BudgetState = BudgetState(),
    val lastSyncAt: Long = 0,
    val pairedAt: Long = 0,
) {
    fun toJson(): String = RelayJson.json.encodeToString(serializer(), this)

    companion object {
        fun fromJson(json: String?, session: DirectionKeys?): Persisted {
            val p = if (json == null) Persisted() else try { RelayJson.json.decodeFromString(serializer(), json) } catch (e: Exception) { Persisted() }
            return p.copy(session = session)
        }
    }
}

data class State(
    val phase: Phase = Phase.UNPAIRED,
    val server: String = Pairing.DEFAULT_SERVER,
    val pairing: PairingSecrets? = null,
    val session: DirectionKeys? = null,
    val outSeq: Long = 0,
    val guard: GuardState = GuardState(),
    val since: String? = null,
    /** `hostTime − localNow` from the last `welcome`/`sync_result`; requests are stamped `now + skewMs`. */
    val skewMs: Long = 0,
    val conversations: List<ConversationSummary> = emptyList(),
    /** The conversation on screen; null is a new chat. */
    val current: String? = null,
    val items: List<ChatItem> = emptyList(),
    val approvals: List<Approval> = emptyList(),
    val alerts: List<RelayAlert> = emptyList(),
    /** PRIVATE/PUBLIC per conversation (key [RemoteSession.NEW_CHAT] for a new chat); default PRIVATE. */
    val privacy: Map<String, Boolean> = emptyMap(),
    /** PLAN/ASK chosen on the chip per conversation; only an explicit choice is sent as `mode`. */
    val modes: Map<String, Mode> = emptyMap(),
    /** The mode each conversation last answered in (from `done`). */
    val lastModes: Map<String, Mode> = emptyMap(),
    val unansweredSyncs: Int = 0,
    val lastSyncAt: Long = 0,
    val hostBudget: Int? = null,
    val budget: BudgetState = BudgetState(),
    val lastDoneAt: Long = 0,
    val pairedAt: Long = 0,
    val stateDrops: Int = 0,
    /** A one-line message for the user (pairing outcome, budget, network). */
    val notice: String? = null,
    /** v2 P6: the direct LAN link is up, so sends go over it and cost no budget. */
    val lanUp: Boolean = false,
) {
    /** "unpaired on the desktop?" after 3 unanswered syncs. */
    val maybeUnpaired: Boolean get() = phase == Phase.PAIRED && unansweredSyncs >= RemoteSession.UNANSWERED_LIMIT
    val inFlight: Boolean get() = items.any { it.status == ItemStatus.SENT_WAITING || it.status == ItemStatus.WORKING } || approvals.isNotEmpty()

    fun persisted() = Persisted(server, session, outSeq, guard.lastCompletedSeq, since, skewMs, privacy, modes, budget, lastSyncAt, pairedAt)
    override fun toString() = "State(phase=$phase, outSeq=$outSeq, inSeq=${guard.lastCompletedSeq}, items=${items.size}, approvals=${approvals.size}, alerts=${alerts.size})"
}

enum class Purpose { HELLO, REQUEST, OTHER }

sealed interface Event {
    class StartPairing(val codeKey: ByteArray, val server: String, val device: String, val appVersion: String, val ephemeral: Ephemeral, val now: Long) : Event {
        override fun toString() = "StartPairing(<secret>)"
    }
    data object CancelPairing : Event
    /** One ntfy message body from the inbound topic. */
    class Body(val body: String, val ntfyId: String?, val now: Long) : Event {
        override fun toString() = "Body(id=$ntfyId)"
    }
    class Send(val id: String, val text: String, val now: Long) : Event {
        override fun toString() = "Send(id=$id)"
    }
    /** Resend an earlier request's text; `asPublic` is the privacy error's "Send as PUBLIC". */
    data class Resend(val requestId: String, val newId: String, val asPublic: Boolean, val now: Long) : Event
    data class SelectConversation(val id: String?) : Event
    data class SetPrivate(val isPrivate: Boolean) : Event
    data class SetMode(val mode: Mode) : Event
    data class Approve(val requestId: String, val callId: String, val now: Long) : Event
    data class Disarm(val requestId: String, val callId: String) : Event
    data class Deny(val requestId: String, val callId: String, val now: Long) : Event
    data class Cancel(val requestId: String, val now: Long) : Event
    data class Sync(val now: Long) : Event
    data class Seen(val alertId: String, val now: Long) : Event
    data class PublishFailed(val purpose: Purpose, val requestId: String?, val reason: String) : Event
    data class ServerBudget(val remaining: Int?, val now: Long) : Event
    data class Tick(val now: Long) : Event
    data object DismissNotice : Event
    /** Forget this pairing on the phone (sends `bye`). */
    data class Forget(val now: Long) : Event
    /** v2 P6: the LAN link came up or went down. */
    data class LanState(val up: Boolean) : Event
    /** v2 P6: one authenticated host message from the LAN link (its own per-connection guard already ran). */
    class LanMessage(val message: kotlinx.serialization.json.JsonElement, val now: Long) : Event {
        override fun toString() = "LanMessage"
    }
    /** v2 P6: a device command finished on the phone; `viaLan` is where it came from. */
    data class DeviceDone(val id: String, val outcome: DeviceOutcome, val viaLan: Boolean, val now: Long) : Event
}

sealed interface Effect {
    /** Seal `json` as `seq`/`ts` under `key` (dir P) and publish every chunk to `topic`. */
    class Publish(
        val topic: String, val key: ByteArray, val json: String, val seq: Long, val ts: Long, val chunks: Int,
        val purpose: Purpose, val requestId: String?,
    ) : Effect {
        override fun toString() = "Publish(topic=${Redact.topic(topic)}, seq=$seq, chunks=$chunks, $purpose)"
    }
    /** Always emitted before a Publish whose seq it reserves. */
    data class Persist(val persisted: Persisted) : Effect
    data class Notify(val notification: PhoneNotification) : Effect
    data class CancelNotify(val tag: String) : Effect
    /** v2 P6: the desktop said where its LAN link listens. */
    data class LanHello(val addrs: List<String>, val port: Int, val epoch: Long) : Effect
    /** v2 P6: run a device command, then dispatch [Event.DeviceDone]. */
    class RunDevice(val id: String, val cmd: String, val args: kotlinx.serialization.json.JsonObject, val viaLan: Boolean) : Effect {
        override fun toString() = "RunDevice(id=$id, cmd=$cmd, viaLan=$viaLan)"
    }
}

data class Step(val state: State, val effects: List<Effect> = emptyList())

/**
 * The phone's relay session as a pure reducer `(State, Event) → (State, List<Effect>)` (S3 §9 and
 * the Android section): pairing on the pairing keys, the switch to session keys on `welcome`,
 * the chat, pending approvals and alerts. Effects are publish, notify and persist; whenever the
 * persisted part changes, Persist comes first, so an outbound seq is reserved before it is sent.
 */
object RemoteSession {
    const val NEW_CHAT = ""
    const val PAIRING_TIMEOUT_MS = 11 * 60_000L      // the desktop's code lives 10 min
    const val ARM_MS = 2_000L
    const val UNANSWERED_LIMIT = 3
    const val MAX_TEXT = 8000
    const val BUSY_TEXT = "a turn is already running in this chat on the desktop"
    const val REJECTED_TEXT = "Not allowed on the desktop"
    const val EXPIRED_TEXT = "The pairing code expired: start again on the desktop"
    const val TRUNCATED_TEXT = "Too large to review here: approve on the desktop"
    const val OUT_OF_BUDGET = "Phone relay out of messages for today"

    fun restore(p: Persisted) = State(
        phase = if (p.session != null) Phase.PAIRED else Phase.UNPAIRED,
        server = p.server, session = p.session, outSeq = p.outSeq, guard = GuardState(lastCompletedSeq = p.inSeq),
        since = p.since, skewMs = p.skewMs, privacy = p.privacy, modes = p.modes, budget = p.budget,
        lastSyncAt = p.lastSyncAt, pairedAt = p.pairedAt,
    )

    /** The topic the phone reads in this state, or null. */
    fun inboundTopic(s: State): String? = when (s.phase) {
        Phase.PAIRING -> s.pairing?.keys?.topicH2P
        Phase.PAIRED -> s.session?.topicH2P
        else -> null
    }

    private fun inboundKey(s: State): ByteArray? = when (s.phase) {
        Phase.PAIRING -> s.pairing?.keys?.keyH2P
        Phase.PAIRED -> s.session?.keyH2P
        else -> null
    }

    fun convKey(conversationId: String?) = conversationId ?: NEW_CHAT
    fun privateFor(s: State, conversationId: String?) = s.privacy[convKey(conversationId)] ?: true
    fun modeFor(s: State, conversationId: String?): Mode =
        s.modes[convKey(conversationId)] ?: conversationId?.let { s.lastModes[it] }?.let { if (it == Mode.PLAN) Mode.PLAN else Mode.ASK } ?: Mode.ASK

    fun reduce(s: State, e: Event): Step {
        val step = inner(s, e)
        val after = step.state.persisted()
        return if (after == s.persisted()) step else Step(step.state, listOf(Effect.Persist(after)) + step.effects)
    }

    private fun inner(s: State, e: Event): Step = when (e) {
        is Event.StartPairing -> startPairing(s, e)
        Event.CancelPairing ->
            if (s.phase == Phase.PAIRED) Step(s) else Step(s.copy(phase = Phase.UNPAIRED, pairing = null, guard = GuardState(), since = null, notice = null))
        is Event.Body -> body(s, e)
        is Event.Send -> {
            val text = e.text.trim().take(MAX_TEXT)
            if (s.phase != Phase.PAIRED) Step(s.copy(notice = "Not paired"))
            else if (text.isEmpty()) Step(s)
            else sendRequest(s, PhoneMessage.Request(e.id, text, s.current, s.modes[convKey(s.current)], privateFor(s, s.current)), e.now)
        }
        is Event.Resend -> {
            val orig = s.items.firstOrNull { it.requestId == e.requestId }
            if (orig == null || s.phase != Phase.PAIRED || orig.text.isEmpty()) Step(s)
            else {
                val s1 = s.copy(items = s.items.map { if (it.requestId == e.requestId) it.copy(offerPublic = false) else it })
                sendRequest(s1, PhoneMessage.Request(e.newId, orig.text, orig.conversationId, orig.mode, if (e.asPublic) false else orig.isPrivate), e.now)
            }
        }
        is Event.SelectConversation ->
            if (e.id == null) Step(s.copy(current = null, privacy = s.privacy - NEW_CHAT, modes = s.modes - NEW_CHAT))
            else Step(s.copy(current = e.id))
        is Event.SetPrivate -> Step(s.copy(privacy = s.privacy + (convKey(s.current) to e.isPrivate)))
        is Event.SetMode -> Step(s.copy(modes = s.modes + (convKey(s.current) to (if (e.mode == Mode.PLAN) Mode.PLAN else Mode.ASK))))
        is Event.Approve -> approve(s, e)
        is Event.Disarm -> Step(s.copy(approvals = s.approvals.map { if (it.requestId == e.requestId && it.callId == e.callId) it.copy(armedUntil = null) else it }))
        // Deny always goes out, even for a card this process no longer holds (a notification's Deny after a restart).
        is Event.Deny -> if (s.phase != Phase.PAIRED) Step(s) else answer(s, e.requestId, e.callId, false, e.now)
        is Event.Cancel -> {
            if (s.phase != Phase.PAIRED) Step(s)
            else when (val r = send(s, PhoneMessage.Cancel(e.requestId), Priority.ESSENTIAL, e.now, Purpose.OTHER, null)) {
                is Sent.Ok -> r.step.let { st -> st.copy(state = st.state.copy(items = st.state.items.map { if (it.requestId == e.requestId) it.copy(cancelling = true) else it })) }
                is Sent.Refused -> Step(s.copy(notice = r.reason))
            }
        }
        is Event.Sync -> if (s.phase != Phase.PAIRED) Step(s) else sync(s, e.now)
        is Event.Seen -> seen(s, e)
        is Event.PublishFailed -> when (e.purpose) {
            Purpose.HELLO -> if (s.phase != Phase.PAIRING) Step(s)
                else Step(s.copy(phase = Phase.UNPAIRED, pairing = null, notice = "Could not reach the relay server (${e.reason})"))
            Purpose.REQUEST -> Step(s.copy(items = s.items.map {
                if (it.requestId == e.requestId) it.copy(status = ItemStatus.NOT_SENT, errorText = "not sent: ${e.reason}") else it
            }))
            Purpose.OTHER -> Step(s.copy(notice = "not sent: ${e.reason}"))
        }
        is Event.ServerBudget -> Step(s.copy(budget = Budget.withServer(s.budget, e.remaining, e.now)))
        is Event.Tick -> {
            val g = ReplayGuard.expire(s.guard, e.now)
            val p = s.pairing
            if (s.phase == Phase.PAIRING && p != null && e.now - p.startedAt > PAIRING_TIMEOUT_MS) {
                Step(s.copy(phase = Phase.EXPIRED, pairing = null, guard = GuardState(), since = null, notice = EXPIRED_TEXT))
            } else Step(if (g === s.guard) s else s.copy(guard = g))
        }
        Event.DismissNotice -> Step(s.copy(notice = null))
        is Event.Forget -> {
            val bye = if (s.phase == Phase.PAIRED) send(s, PhoneMessage.Bye, Priority.ESSENTIAL, e.now, Purpose.OTHER, null) else null
            val base = if (bye is Sent.Ok) bye.step.state else s
            val fresh = State(server = base.server, outSeq = base.outSeq, budget = base.budget)
            val effects = (if (bye is Sent.Ok) bye.step.effects.filterIsInstance<Effect.Publish>() else emptyList()) +
                s.approvals.map { Effect.CancelNotify(it.tag) }
            Step(fresh, effects)
        }
        is Event.LanState -> Step(s.copy(lanUp = e.up && s.phase == Phase.PAIRED))
        is Event.LanMessage -> lanMessage(s, e)
        is Event.DeviceDone -> deviceDone(s, e)
    }

    // ── v2 P6: the LAN link ─────────────────────────────────────────────────────────────────

    private fun lanMessage(s: State, e: Event.LanMessage): Step {
        if (s.phase != Phase.PAIRED) return Step(s)
        val m = RelayJson.decodeHost(e.message) ?: return Step(s.copy(stateDrops = s.stateDrops + 1))
        return when (m) {
            is HostMessage.Welcome -> Step(s.copy(stateDrops = s.stateDrops + 1))
            is HostMessage.DeviceCommand -> Step(s, listOf(Effect.RunDevice(m.id, m.cmd, m.args, viaLan = true)))
            else -> host(s.copy(unansweredSyncs = 0), m, e.now)
        }
    }

    /** A device result goes back the way the command came: LAN-only unless the desktop sent it over ntfy. */
    private fun deviceDone(s: State, e: Event.DeviceDone): Step {
        if (s.phase != Phase.PAIRED) return Step(s)
        val link = LinkSelector.select(lanUp = s.lanUp, relayUp = true, deviceOnly = true, relayAllowed = !e.viaLan)
        if (link == Link.NONE) return Step(s)
        val msg = PhoneMessage.DeviceResult(e.id, e.outcome.ok, e.outcome.data, e.outcome.error?.take(2000))
        return when (val r = send(s, msg, Priority.BACKGROUND, e.now, Purpose.OTHER, null)) {
            is Sent.Ok -> r.step
            is Sent.Refused -> Step(s)
        }
    }

    // ── sending ─────────────────────────────────────────────────────────────────────────────

    private sealed interface Sent {
        class Ok(val step: Step) : Sent
        class Refused(val reason: String) : Sent
    }

    /** Reserves the next seq and emits the publish, if the budget admits it. */
    private fun send(s: State, msg: PhoneMessage, priority: Priority, now: Long, purpose: Purpose, requestId: String?): Sent {
        val keys = when (s.phase) {
            Phase.PAIRING -> s.pairing?.keys
            Phase.PAIRED -> s.session
            else -> null
        } ?: return Sent.Refused("Not paired")
        val json = RelayJson.encode(msg)
        // v2 P6: over the LAN link (paired only) there is no chunk limit and no budget.
        val lan = s.lanUp && s.phase == Phase.PAIRED
        val chunks = if (lan) 1 else Chunker.chunkCount(json)
        if (chunks > Chunker.MAX_CHUNKS) return Sent.Refused("message too long")
        if (!lan && !Budget.admit(s.budget, priority, chunks, now)) return Sent.Refused(OUT_OF_BUDGET)
        val seq = s.outSeq + 1
        val ns = s.copy(outSeq = seq, budget = if (lan) s.budget else Budget.record(s.budget, chunks, now))
        return Sent.Ok(Step(ns, listOf(Effect.Publish(keys.topicP2H, keys.keyP2H, json, seq, now + s.skewMs, chunks, purpose, requestId))))
    }

    private fun sendRequest(s: State, req: PhoneMessage.Request, now: Long): Step {
        val item = ChatItem(req.id, req.conversationId, req.text, req.isPrivate, req.mode, ItemStatus.SENT_WAITING, now)
        return when (val r = send(s, req, Priority.REQUEST, now, Purpose.REQUEST, req.id)) {
            is Sent.Ok -> r.step.copy(state = r.step.state.copy(items = r.step.state.items + item))
            is Sent.Refused -> Step(s.copy(items = s.items + item.copy(status = ItemStatus.NOT_SENT, errorText = r.reason)))
        }
    }

    private fun sync(s: State, now: Long): Step = when (val r = send(s, PhoneMessage.Sync, Priority.BACKGROUND, now, Purpose.OTHER, null)) {
        is Sent.Ok -> r.step.copy(state = r.step.state.copy(unansweredSyncs = s.unansweredSyncs + 1, lastSyncAt = now))
        is Sent.Refused -> Step(s.copy(notice = r.reason))
    }

    private fun answer(s: State, requestId: String, callId: String, approved: Boolean, now: Long): Step {
        val tag = "approval:$requestId:$callId"
        return when (val r = send(s, PhoneMessage.ConfirmResponse(requestId, callId, approved), Priority.ESSENTIAL, now, Purpose.OTHER, null)) {
            is Sent.Ok -> Step(
                r.step.state.copy(approvals = r.step.state.approvals.filterNot { it.requestId == requestId && it.callId == callId }),
                r.step.effects + Effect.CancelNotify(tag),
            )
            is Sent.Refused -> Step(s.copy(notice = r.reason))
        }
    }

    private fun approve(s: State, e: Event.Approve): Step {
        val a = s.approvals.firstOrNull { it.requestId == e.requestId && it.callId == e.callId } ?: return Step(s)
        if (!a.canAllow || s.phase != Phase.PAIRED) return Step(s)
        if (a.risk == Risk.DANGEROUS) {
            val armed = a.armedUntil
            if (armed == null) {
                return Step(s.copy(approvals = s.approvals.map { if (it === a) it.copy(armedUntil = e.now + ARM_MS) else it }))
            }
            if (e.now < armed) return Step(s)
        }
        return answer(s, a.requestId, a.callId, true, e.now)
    }

    private fun seen(s: State, e: Event.Seen): Step {
        if (s.phase != Phase.PAIRED) return Step(s)
        val gone = if (e.alertId == "all") s.alerts else s.alerts.filter { it.id == e.alertId }
        return when (val r = send(s, PhoneMessage.Seen(e.alertId), Priority.BACKGROUND, e.now, Purpose.OTHER, null)) {
            is Sent.Ok -> Step(
                r.step.state.copy(alerts = r.step.state.alerts - gone.toSet()),
                r.step.effects + gone.map { Effect.CancelNotify("alert:${it.id}") },
            )
            is Sent.Refused -> Step(s.copy(notice = r.reason))
        }
    }

    // ── pairing ─────────────────────────────────────────────────────────────────────────────

    private fun startPairing(s: State, e: Event.StartPairing): Step {
        if (s.phase == Phase.PAIRED) return Step(s.copy(notice = "Already paired: forget this pairing first"))
        if (!Pairing.isHttpsServer(e.server)) return Step(s.copy(notice = "the relay server must be an https:// URL"))
        if (e.codeKey.size != 32) return Step(s.copy(notice = "check the code"))
        val keys = RelayCrypto.pairingKeys(e.codeKey)
        val ns = s.copy(
            phase = Phase.PAIRING, server = e.server, pairing = PairingSecrets(e.codeKey, e.ephemeral, keys, e.now), session = null,
            guard = GuardState(), since = null, skewMs = 0, notice = null, items = emptyList(), approvals = emptyList(),
            alerts = emptyList(), conversations = emptyList(), current = null, unansweredSyncs = 0,
        )
        val device = e.device.trim().take(80).ifEmpty { "Android phone" }
        val hello = PhoneMessage.Hello(device, e.appVersion.take(40), RelayCrypto.b64url(e.ephemeral.pub), e.now + ns.skewMs)
        return when (val r = send(ns, hello, Priority.ESSENTIAL, e.now, Purpose.HELLO, null)) {
            is Sent.Ok -> r.step
            is Sent.Refused -> Step(s.copy(notice = r.reason))
        }
    }

    // ── inbound ─────────────────────────────────────────────────────────────────────────────

    private fun body(s: State, e: Event.Body): Step {
        val key = inboundKey(s) ?: return Step(s)
        val (g, r) = ReplayGuard.accept(s.guard, Dir.HOST, key, e.body, e.now)
        val ns = s.copy(guard = g, since = e.ntfyId ?: s.since)
        if (r !is GuardResult.Received) return Step(ns)
        val m = RelayJson.decodeHost(r.message) ?: return Step(ns.copy(stateDrops = ns.stateDrops + 1))
        // Before pairing completes the phone processes only `welcome`.
        if (s.phase == Phase.PAIRING && m !is HostMessage.Welcome) return Step(ns.copy(stateDrops = ns.stateDrops + 1))
        return host(ns.copy(unansweredSyncs = 0), m, e.now)
    }

    private fun host(s: State, m: HostMessage, now: Long): Step = when (m) {
        is HostMessage.Welcome -> welcome(s, m, now)
        is HostMessage.ConfirmRequest -> {
            if (s.approvals.any { it.requestId == m.id && it.callId == m.call.id }) Step(s)
            else {
                val a = Approval(m.id, m.call.id, m.call.name, m.call.args, m.risk, m.preview, m.description, m.truncated, now)
                val text = if (a.truncated) TRUNCATED_TEXT else (a.preview ?: a.description)
                Step(
                    s.copy(approvals = s.approvals + a),
                    listOf(Effect.Notify(PhoneNotification(a.tag, Channel.APPROVALS, "${a.risk.name}: ${a.name}", text, a.requestId, a.callId, denyOnly = true))),
                )
            }
        }
        is HostMessage.Working -> Step(s.copy(items = s.items.map {
            if (it.requestId == m.id && it.status == ItemStatus.SENT_WAITING) it.copy(status = ItemStatus.WORKING, tools = m.tools) else it
        }))
        is HostMessage.Done -> done(s, m, now)
        is HostMessage.Error -> {
            val text = if (m.kind == ErrorKind.BUSY) BUSY_TEXT else m.message
            val id = m.id
            if (id != null && s.items.any { it.requestId == id }) {
                val closed = s.approvals.filter { it.requestId == id }
                Step(
                    s.copy(
                        items = s.items.map {
                            if (it.requestId == id) it.copy(status = ItemStatus.ERROR, errorKind = m.kind, errorText = text, offerPublic = m.kind == ErrorKind.PRIVACY, cancelling = false) else it
                        },
                        approvals = s.approvals - closed.toSet(), lastDoneAt = now,
                    ),
                    closed.map { Effect.CancelNotify(it.tag) },
                )
            } else Step(s.copy(notice = text))
        }
        is HostMessage.Alerts -> {
            val known = s.alerts.map { it.id }.toSet()
            val fresh = m.items.filter { it.id !in known }
            Step(s.copy(alerts = s.alerts + fresh), alertNotifications(fresh))
        }
        is HostMessage.SyncResult -> Step(
            s.copy(alerts = m.alerts, conversations = m.conversations, hostBudget = m.budget.remaining, skewMs = m.hostTime - now),
        )
        is HostMessage.LanHello -> Step(s, listOf(Effect.LanHello(m.addrs, m.port, m.epoch)))
        is HostMessage.LanReady -> Step(s)
        // Over ntfy only when the desktop flagged it tiny and allowed.
        is HostMessage.DeviceCommand -> Step(s, listOf(Effect.RunDevice(m.id, m.cmd, m.args, viaLan = false)))
    }

    private fun alertNotifications(fresh: List<RelayAlert>): List<Effect> {
        val urgent = fresh.filter { it.level != AlertLevel.INFO }.map {
            Effect.Notify(PhoneNotification("alert:${it.id}", Channel.ALERTS, it.title, it.body))
        }
        val info = fresh.filter { it.level == AlertLevel.INFO }
        val summary = when (info.size) {
            0 -> emptyList()
            1 -> listOf(Effect.Notify(PhoneNotification("alert:${info[0].id}", Channel.ALERTS, info[0].title, info[0].body)))
            else -> listOf(Effect.Notify(PhoneNotification("alerts:info", Channel.ALERTS, "${info.size} updates from LEONIS", info.joinToString(" · ") { it.title })))
        }
        return urgent + summary
    }

    private fun welcome(s: State, m: HostMessage.Welcome, now: Long): Step {
        val p = s.pairing
        if (s.phase != Phase.PAIRING || p == null) return Step(s)
        if (!m.accepted) {
            return Step(s.copy(phase = Phase.REJECTED, pairing = null, guard = GuardState(), since = null, notice = REJECTED_TEXT))
        }
        val shared = m.pub?.let { pub ->
            try { RelayCrypto.sharedSecret(p.ephemeral.privateKey, RelayCrypto.unb64url(pub)) } catch (e: IllegalArgumentException) { null }
        } ?: return Step(s.copy(phase = Phase.UNPAIRED, pairing = null, guard = GuardState(), since = null, notice = "Pairing failed: the desktop sent a bad key"))
        // Session keys; the code key and ephemeral private key are dropped with `pairing`. A fresh
        // key is a fresh stream, so inbound seqs are compared from zero again (the host does the same).
        val ns = s.copy(
            phase = Phase.PAIRED, pairing = null, session = RelayCrypto.sessionKeys(p.codeKey, shared),
            guard = GuardState(), since = null, skewMs = m.hostTime - now, pairedAt = now, notice = null,
        )
        // Ask for the conversations and alerts at once; the host follows the session topic from 10m back.
        return sync(ns, now)
    }

    private fun done(s: State, m: HostMessage.Done, now: Long): Step {
        val prev = s.items.firstOrNull { it.requestId == m.id }
        val answered = { it: ChatItem ->
            it.copy(
                status = ItemStatus.ANSWERED, conversationId = m.conversationId, answer = m.text, answerMode = m.mode,
                models = m.models, stopped = m.stopped, offerPublic = false, cancelling = false, errorKind = null, errorText = null,
            )
        }
        val items = if (prev != null) s.items.map { if (it.requestId == m.id) answered(it) else it }
        else s.items + answered(ChatItem(m.id, m.conversationId, "", privateFor(s, m.conversationId), null, ItemStatus.ANSWERED, now))
        var privacy = s.privacy
        var modes = s.modes
        var current = s.current
        if (prev != null && prev.conversationId == null) {
            // The new chat now has an id: its chips carry over.
            s.privacy[NEW_CHAT]?.let { if (m.conversationId !in privacy) privacy = privacy + (m.conversationId to it) }
            s.modes[NEW_CHAT]?.let { if (m.conversationId !in modes) modes = modes + (m.conversationId to it) }
            privacy = privacy - NEW_CHAT
            modes = modes - NEW_CHAT
            if (current == null) current = m.conversationId
        }
        val conversations = if (s.conversations.any { it.id == m.conversationId }) s.conversations
        else listOf(ConversationSummary(m.conversationId, null, "", Origin.PHONE)) + s.conversations
        // The desktop's answer wins: any card still open for this request is closed.
        val closed = s.approvals.filter { it.requestId == m.id }
        return Step(
            s.copy(
                items = items, privacy = privacy, modes = modes, current = current, conversations = conversations,
                lastModes = s.lastModes + (m.conversationId to m.mode), approvals = s.approvals - closed.toSet(), lastDoneAt = now,
            ),
            closed.map { Effect.CancelNotify(it.tag) } +
                Effect.Notify(PhoneNotification("answer:${m.id}", Channel.ALERTS, "LEONIS answered", m.text.take(140))),
        )
    }
}
