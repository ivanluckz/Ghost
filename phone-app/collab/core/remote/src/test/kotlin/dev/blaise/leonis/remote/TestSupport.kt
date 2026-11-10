package dev.blaise.leonis.remote

import java.io.File
import java.io.IOException
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

/** contracts/fixtures/relay-vectors.json, written by host/src/relay/vectors.ts. */
object Fixture {
    val root: JsonObject by lazy {
        val path = System.getProperty("leonis.vectors")
            ?: File(System.getProperty("user.dir")).resolve("../../contracts/fixtures/relay-vectors.json").path
        RelayJson.json.parseToJsonElement(File(path).readText()).jsonObject
    }

    fun obj(name: String): JsonObject = root.getValue(name).jsonObject
    fun str(o: JsonElement, name: String): String = o.jsonObject.getValue(name).jsonPrimitive.content
    fun hex(o: JsonElement, name: String): ByteArray = Hex.decode(str(o, name))

    /** "pairingKeys.keyP2H" → those bytes. */
    fun key(dotted: String): ByteArray {
        val (group, field) = dotted.split('.')
        return hex(obj(group), field)
    }

    val codeKey: ByteArray get() = hex(obj("pairing"), "codeKey")
    val pairingKeys: DirectionKeys get() = keys("pairingKeys")
    val sessionKeys: DirectionKeys get() = keys("sessionKeys")

    private fun keys(name: String): DirectionKeys {
        val o = obj(name)
        return DirectionKeys(str(o, "topicH2P"), str(o, "topicP2H"), hex(o, "keyH2P"), hex(o, "keyP2H"))
    }
}

/** An in-memory ntfy: per-topic caches with ids, `since`, `poll=1`, live subscribers and failures. */
class FakeTransport : RelayTransport {
    val topics = HashMap<String, MutableList<NtfyEvent>>()
    private val subscribers = HashMap<String, MutableList<(NtfyEvent) -> Unit>>()
    var failNextPublishes = 0
    var account: Int? = null
    var accountCalls = 0
    private var nextId = 0
    var time = 1_790_000_000L

    fun bodies(topic: String): List<String> = topics[topic].orEmpty().mapNotNull { it.message }

    override fun publish(topic: String, body: String) {
        if (failNextPublishes > 0) {
            failNextPublishes--
            throw IOException("relay down")
        }
        require(body.length <= 4096) { "ntfy would turn this into an attachment" }
        val ev = NtfyEvent("m${++nextId}", time++, "message", topic, body)
        topics.getOrPut(topic) { mutableListOf() }.add(ev)
        subscribers[topic]?.toList()?.forEach { it(ev) }
    }

    override fun poll(topic: String, since: String): List<NtfyEvent> = after(topic, since)

    override fun subscribe(topic: String, since: String, onMessage: (NtfyEvent) -> Unit, onConnected: (Boolean) -> Unit): RelayTransport.Subscription {
        val list = subscribers.getOrPut(topic) { mutableListOf() }
        list.add(onMessage)
        onConnected(true)
        after(topic, since).forEach(onMessage)
        return RelayTransport.Subscription { list.remove(onMessage) }
    }

    fun subscriberCount(topic: String) = subscribers[topic]?.size ?: 0

    override fun accountRemaining(): Int? {
        accountCalls++
        return account
    }

    private fun after(topic: String, since: String): List<NtfyEvent> {
        val all = topics[topic].orEmpty()
        val i = all.indexOfFirst { it.id == since }
        return if (i >= 0) all.drop(i + 1) else all.toList()       // "10m" etc.: everything cached
    }
}

/** The desktop side in tests: seals host messages and opens phone ones. */
class TestHost(var keys: DirectionKeys) {
    var seq = 0L

    fun seal(m: HostMessage, ts: Long, key: ByteArray = keys.keyH2P, seqOverride: Long? = null): List<String> {
        val s = seqOverride ?: ++seq
        return Chunker.sealPayload(Chunker.pack(RelayJson.encodeHost(m)), Dir.HOST, s, ts, key)
    }

    fun open(body: String, key: ByteArray = keys.keyP2H): Pair<Header, PhoneMessage> {
        val o = Envelope.open(body, key)
        val json = RelayJson.json.parseToJsonElement(Chunker.unpack(o.piece, o.header.deflated))
        return o.header to RelayJson.decodePhone(json)!!
    }
}

/** Runs posted callbacks later, like the app's single relay thread. */
class Loop {
    private val tasks = ArrayDeque<() -> Unit>()
    val post: (() -> Unit) -> Unit = { tasks.addLast(it) }
    fun run() {
        while (tasks.isNotEmpty()) tasks.removeFirst()()
    }
}

class RecordingHost : EngineHost {
    val persisted = mutableListOf<Persisted>()
    val notified = mutableListOf<PhoneNotification>()
    val cancelled = mutableListOf<String>()
    val logs = mutableListOf<String>()
    override fun persist(p: Persisted) { persisted.add(p) }
    override fun notify(n: PhoneNotification) { notified.add(n) }
    override fun cancelNotification(tag: String) { cancelled.add(tag) }
    override fun log(message: String) { logs.add(message) }
}
