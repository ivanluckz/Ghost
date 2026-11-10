package dev.blaise.leonis.remote

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import kotlinx.serialization.json.put

/*
 * v2 P7 — phone control, pure JVM. The host's phone.* tools send `device_command`s; the app's
 * LeonisAccessibilityService is a thin [PhoneActuator]; everything else — argument codecs, the tree
 * serializer, the safety gate and result encoding — lives here so the JVM tests cover it.
 */

/** A point as fractions of the screen (0..1 from the top left). */
data class Frac(val x: Double, val y: Double)

enum class SystemKey { BACK, HOME, RECENTS, NOTIFICATIONS }

sealed interface PhoneCommand {
    data class Tree(val maxChars: Int) : PhoneCommand
    data class TapRef(val ref: Int) : PhoneCommand
    data class TapAt(val at: Frac) : PhoneCommand
    data class Swipe(val from: Frac, val to: Frac, val durationMs: Long) : PhoneCommand
    data class Type(val ref: Int?, val text: String, val confirmed: Boolean) : PhoneCommand {
        override fun toString() = "Type(ref=$ref, text=${text.length} chars, confirmed=$confirmed)"
    }
    data class Key(val key: SystemKey) : PhoneCommand
    data class OpenPackage(val pkg: String) : PhoneCommand
    data class OpenUrl(val url: String) : PhoneCommand
    data class Screenshot(val maxPx: Int, val quality: Int) : PhoneCommand
}

/** Parses `device_command {cmd, args}`; a Left is the error the host sees. */
object PhoneCommandCodec {
    const val TREE_MAX = 60_000
    const val TREE_DEFAULT = 20_000
    private val PKG = Regex("^[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z0-9_]+)+$")

    sealed interface Parsed {
        data class Ok(val command: PhoneCommand) : Parsed
        data class Bad(val error: String) : Parsed
    }

    fun parse(cmd: String, args: JsonObject): Parsed = try {
        Parsed.Ok(
            when (cmd) {
                "tree" -> PhoneCommand.Tree((int(args, "maxChars") ?: TREE_DEFAULT).coerceIn(1000, TREE_MAX))
                "tap" -> int(args, "ref")?.let { PhoneCommand.TapRef(positive(it)) } ?: PhoneCommand.TapAt(frac(args, null))
                "swipe" -> PhoneCommand.Swipe(frac(args, "from"), frac(args, "to"), (args["durationMs"]?.jsonPrimitive?.longOrNull ?: 300L).coerceIn(50L, 3000L))
                "type" -> {
                    val text = str(args, "text") ?: throw IllegalArgumentException("type needs text")
                    require(text.length <= 2000) { "text is longer than 2000 characters" }
                    PhoneCommand.Type(int(args, "ref")?.let(::positive), text, args["confirmed"]?.jsonPrimitive?.booleanOrNull == true)
                }
                "key" -> PhoneCommand.Key(
                    when (str(args, "key")) {
                        "back" -> SystemKey.BACK
                        "home" -> SystemKey.HOME
                        "recents" -> SystemKey.RECENTS
                        "notifications" -> SystemKey.NOTIFICATIONS
                        else -> throw IllegalArgumentException("key must be back, home, recents or notifications")
                    },
                )
                "open" -> {
                    val pkg = str(args, "package")
                    val url = str(args, "url")
                    when {
                        pkg != null && url == null -> { require(PKG.matches(pkg)) { "not a package name" }; PhoneCommand.OpenPackage(pkg) }
                        url != null && pkg == null -> {
                            require(url.startsWith("https://", true) || url.startsWith("http://", true)) { "only http and https URLs open" }
                            PhoneCommand.OpenUrl(url)
                        }
                        else -> throw IllegalArgumentException("open needs exactly one of package or url")
                    }
                }
                "screenshot" -> PhoneCommand.Screenshot((int(args, "maxPx") ?: 1080).coerceIn(240, 1080), (int(args, "quality") ?: 70).coerceIn(30, 90))
                else -> throw UnsupportedOperationException("unsupported: $cmd")
            },
        )
    } catch (e: UnsupportedOperationException) {
        Parsed.Bad(e.message ?: "unsupported")
    } catch (e: IllegalArgumentException) {
        Parsed.Bad("bad arguments: ${e.message}")
    }

    private fun positive(n: Int): Int { require(n >= 1) { "ref must be 1 or more" }; return n }
    private fun int(o: JsonObject, k: String): Int? = (o[k] as? JsonPrimitive)?.let { p -> p.intOrNull ?: p.doubleOrNull?.takeIf { it % 1.0 == 0.0 }?.toInt() }
    private fun str(o: JsonObject, k: String): String? = (o[k] as? JsonPrimitive)?.takeIf { it.isString }?.contentOrNull
    private fun frac(o: JsonObject, k: String?): Frac {
        val p = if (k == null) o else (o[k] as? JsonObject ?: throw IllegalArgumentException("$k must be {x, y}"))
        val x = (p["x"] as? JsonPrimitive)?.doubleOrNull
        val y = (p["y"] as? JsonPrimitive)?.doubleOrNull
        require(x != null && y != null && x in 0.0..1.0 && y in 0.0..1.0) { "${k ?: "point"} needs x and y between 0 and 1" }
        return Frac(x, y)
    }
}

data class Bounds(val left: Int, val top: Int, val right: Int, val bottom: Int) {
    val width get() = right - left
    val height get() = bottom - top
    val empty get() = width <= 0 || height <= 0
}

/**
 * One accessibility node, copied out of AccessibilityNodeInfo by the app. [id] is the app's own
 * handle (its index in the snapshot) so a ref can be mapped back to the live node.
 */
data class UiNode(
    val id: Int,
    val className: String,
    val text: String? = null,
    val desc: String? = null,
    val bounds: Bounds = Bounds(0, 0, 0, 0),
    val clickable: Boolean = false,
    val editable: Boolean = false,
    val password: Boolean = false,
    val scrollable: Boolean = false,
    val checked: Boolean? = null,
    val focused: Boolean = false,
    val children: List<UiNode> = emptyList(),
)

/** The serialized tree: the text the model reads, ref → node id, which refs are password fields. */
data class TreeSnapshot(val pkg: String?, val text: String, val refs: Map<Int, Int>, val passwords: Set<Int>, val truncated: Boolean) {
    fun toJson(): JsonObject = buildJsonObject {
        put("pkg", pkg)
        put("text", text)
        put("refs", refs.size)
        put("passwords", JsonArray(passwords.sorted().map { JsonPrimitive(it) }))
        put("truncated", truncated)
    }
}

/**
 * Compact indented text, one line per kept node: `[n] Button "OK" (0.50,0.91) clickable`. Interactive
 * nodes (clickable, editable, scrollable) get a ref; text-only nodes are shown without one; empty
 * layout wrappers are skipped (their children are lifted). The position is the node's centre as screen
 * fractions, so it can also be tapped with x, y. Password text is never included.
 */
object TreeSerializer {
    private const val MAX_TEXT = 80

    fun serialize(root: UiNode?, pkg: String?, screenW: Int, screenH: Int, maxChars: Int = PhoneCommandCodec.TREE_DEFAULT): TreeSnapshot {
        val sb = StringBuilder()
        val refs = LinkedHashMap<Int, Int>()
        val passwords = LinkedHashSet<Int>()
        var truncated = false
        fun visit(n: UiNode, depth: Int) {
            if (truncated) return
            val interactive = n.clickable || n.editable || n.scrollable
            val label = label(n)
            val keep = interactive || label != null
            var childDepth = depth
            if (keep && !n.bounds.empty) {
                val ref = if (interactive) refs.size + 1 else null
                val line = buildString {
                    repeat(depth) { append("  ") }
                    if (ref != null) append("[").append(ref).append("] ")
                    append(shortClass(n.className))
                    if (label != null) append(" \"").append(label).append('"')
                    append(" (").append(fmt(centre(n.bounds.left, n.bounds.right, screenW))).append(',').append(fmt(centre(n.bounds.top, n.bounds.bottom, screenH))).append(')')
                    if (n.clickable) append(" clickable")
                    if (n.editable) append(" editable")
                    if (n.password) append(" password")
                    if (n.scrollable) append(" scrollable")
                    if (n.checked == true) append(" checked")
                    if (n.focused) append(" focused")
                }
                if (sb.length + line.length + 1 > maxChars) { truncated = true; return }
                if (ref != null) {
                    refs[ref] = n.id
                    if (n.password) passwords.add(ref)
                }
                sb.append(line).append('\n')
                childDepth = depth + 1
            }
            for (c in n.children) visit(c, childDepth)
        }
        if (root != null) visit(root, 0)
        return TreeSnapshot(pkg, sb.toString().trimEnd(), refs, passwords, truncated)
    }

    fun label(n: UiNode): String? {
        if (n.password) return n.desc?.let(::clean)?.ifBlank { null } ?: "password"
        val t = listOfNotNull(n.text, n.desc).map(::clean).filter { it.isNotBlank() }.distinct().joinToString(" · ")
        return t.ifBlank { null }
    }

    private fun clean(s: String): String {
        val one = s.replace(Regex("\\s+"), " ").replace("\"", "'").trim()
        return if (one.length > MAX_TEXT) one.take(MAX_TEXT - 1) + "…" else one
    }
    private fun shortClass(c: String) = c.substringAfterLast('.').ifBlank { "View" }
    private fun centre(a: Int, b: Int, size: Int) = if (size <= 0) 0.0 else ((a + b) / 2.0 / size).coerceIn(0.0, 1.0)
    private fun fmt(d: Double) = String.format(java.util.Locale.ROOT, "%.2f", d)
}

/** Screenshot output size: longest side at most [maxPx], aspect kept. */
fun scaledSize(w: Int, h: Int, maxPx: Int): Pair<Int, Int> {
    val longest = maxOf(w, h)
    if (longest <= maxPx || longest <= 0) return w to h
    val f = maxPx.toDouble() / longest
    return maxOf(1, Math.round(w * f).toInt()) to maxOf(1, Math.round(h * f).toInt())
}

/**
 * The phone-side safety switch. Control works only while the user enabled it in the app AND the
 * accessibility service is on. The first accepted command starts a session (the app shows the
 * "Your laptop is controlling this phone" notification with Stop); 2 minutes without a command ends it.
 * Stop turns control off and answers "stopped by user" until the user enables it again.
 */
class ControlGate(private val idleMs: Long = IDLE_MS) {
    @Volatile var enabled = false; private set
    @Volatile var serviceOn = false
    @Volatile var stoppedByUser = false; private set
    @Volatile var sessionActive = false; private set
    private var lastCommandAt = 0L

    @Synchronized fun setEnabled(on: Boolean) {
        enabled = on
        if (on) stoppedByUser = false else sessionActive = false
    }

    @Synchronized fun stop() {
        enabled = false
        stoppedByUser = true
        sessionActive = false
    }

    /** null when the command may run; otherwise the error to send. Starts or extends the session. */
    @Synchronized fun admit(now: Long): String? {
        val why = when {
            stoppedByUser -> STOPPED
            !enabled -> "phone control is off in the Spectre app"
            !serviceOn -> "the Spectre accessibility service is off (Settings → Accessibility → Spectre)"
            else -> null
        }
        if (why != null) return why
        sessionActive = true
        lastCommandAt = now
        return null
    }

    /** True when this tick ended an idle session. */
    @Synchronized fun tick(now: Long): Boolean {
        if (sessionActive && now - lastCommandAt >= idleMs) { sessionActive = false; return true }
        return false
    }

    companion object {
        const val IDLE_MS = 120_000L
        const val STOPPED = "stopped by user"
    }
}

/** What the app's accessibility service does. Return null on success or an error string. */
interface PhoneActuator {
    fun tree(maxChars: Int): TreeSnapshot?
    /** The node id behind a ref of the LAST tree, or null if that tree has no such ref. */
    fun tapNode(nodeId: Int): String?
    fun tapAt(at: Frac): String?
    fun swipe(from: Frac, to: Frac, durationMs: Long): String?
    /** Sets the text of the node (or the focused editable when null). */
    fun type(nodeId: Int?, text: String): String?
    /** Whether the node (or the focused field when null) is a password field, read live. */
    fun isPassword(nodeId: Int?): Boolean
    fun key(key: SystemKey): String?
    fun openPackage(pkg: String): String?
    fun openUrl(url: String): String?
    /** JPEG bytes base64 plus size, or an error. */
    fun screenshot(maxPx: Int, quality: Int): Shot
    fun foreground(): String?
}

data class Shot(val base64: String? = null, val width: Int = 0, val height: Int = 0, val error: String? = null)

/** The [DeviceCommandHandler] behind phone control: parse, gate, check passwords, act, encode. */
class PhoneControlHandler(
    private val gate: ControlGate,
    private val actuator: () -> PhoneActuator?,
    private val clock: () -> Long = System::currentTimeMillis,
    private val onSession: (active: Boolean) -> Unit = {},
) : DeviceCommandHandler {
    @Volatile private var lastRefs: Map<Int, Int> = emptyMap()

    override fun handle(cmd: String, args: JsonObject): DeviceOutcome {
        val command = when (val p = PhoneCommandCodec.parse(cmd, args)) {
            is PhoneCommandCodec.Parsed.Bad -> return DeviceOutcome(false, error = p.error)
            is PhoneCommandCodec.Parsed.Ok -> p.command
        }
        val wasActive = gate.sessionActive
        gate.admit(clock())?.let { return DeviceOutcome(false, error = it) }
        if (!wasActive) onSession(true)
        val a = actuator() ?: return DeviceOutcome(false, error = "the Spectre accessibility service is off (Settings → Accessibility → Spectre)")
        return run(a, command)
    }

    /** Called every few seconds by the app: ends an idle session. */
    fun tick() { if (gate.tick(clock())) onSession(false) }

    private fun node(ref: Int): Int? = lastRefs[ref]

    private fun run(a: PhoneActuator, c: PhoneCommand): DeviceOutcome = when (c) {
        is PhoneCommand.Tree -> {
            val t = a.tree(c.maxChars) ?: return DeviceOutcome(false, error = "no active window")
            lastRefs = t.refs
            DeviceOutcome(true, t.toJson())
        }
        is PhoneCommand.Screenshot -> {
            val s = a.screenshot(c.maxPx, c.quality)
            if (s.base64 == null) DeviceOutcome(false, error = s.error ?: "screenshot failed")
            else DeviceOutcome(true, buildJsonObject { put("mime", "image/jpeg"); put("base64", s.base64); put("width", s.width); put("height", s.height); put("pkg", a.foreground()) })
        }
        is PhoneCommand.TapRef -> node(c.ref)?.let { done(a, a.tapNode(it)) } ?: noRef(c.ref)
        is PhoneCommand.TapAt -> done(a, a.tapAt(c.at))
        is PhoneCommand.Swipe -> done(a, a.swipe(c.from, c.to, c.durationMs))
        is PhoneCommand.Type -> {
            val id = c.ref?.let { node(it) ?: return noRef(it) }
            if (a.isPassword(id) && !c.confirmed) DeviceOutcome(false, error = "refused: ${c.ref?.let { "[$it]" } ?: "the focused field"} is a password field; the host must confirm")
            else done(a, a.type(id, c.text))
        }
        is PhoneCommand.Key -> done(a, a.key(c.key))
        is PhoneCommand.OpenPackage -> done(a, a.openPackage(c.pkg))
        is PhoneCommand.OpenUrl -> done(a, a.openUrl(c.url))
    }

    private fun noRef(ref: Int) = DeviceOutcome(false, error = "no [$ref] in the last tree; run phone.tree again")
    private fun done(a: PhoneActuator, error: String?): DeviceOutcome =
        if (error != null) DeviceOutcome(false, error = error) else DeviceOutcome(true, buildJsonObject { put("pkg", a.foreground()) })
}

