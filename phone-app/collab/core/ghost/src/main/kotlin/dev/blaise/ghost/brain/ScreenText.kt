package dev.blaise.ghost.brain

import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonPrimitive
import kotlin.math.abs

/**
 * Reads the numbered screen text that read_screen returns (core/remote TreeSerializer lines:
 * `[ref] Class "label" (x,y) flags`), so a tap can be checked against what it will really hit.
 */
object ScreenText {
    data class Line(val ref: Int?, val label: String, val x: Double, val y: Double)

    private val REF = Regex("^\\s*\\[(\\d+)]")
    private val LABEL = Regex("\"([^\"]*)\"")
    private val CENTRE = Regex("\\((\\d\\.\\d\\d),(\\d\\.\\d\\d)\\)")
    private const val NEAR = 0.06

    fun lines(text: String): List<Line> = text.lines().mapNotNull { l ->
        val label = LABEL.find(l)?.groupValues?.get(1) ?: return@mapNotNull null
        val c = CENTRE.find(l) ?: return@mapNotNull null
        Line(REF.find(l)?.groupValues?.get(1)?.toIntOrNull(), label, c.groupValues[1].toDouble(), c.groupValues[2].toDouble())
    }

    fun labelForRef(text: String, ref: Int): String? = lines(text).firstOrNull { it.ref == ref }?.label

    /** The best line for a text tap: an exact label, then one that starts with it, then one that contains it. */
    fun find(text: String, needle: String): Line? {
        val n = needle.trim().lowercase()
        if (n.isEmpty()) return null
        val all = lines(text)
        return all.firstOrNull { it.label.lowercase() == n }
            ?: all.firstOrNull { it.label.lowercase().startsWith(n) }
            ?: all.firstOrNull { it.label.lowercase().contains(n) }
    }

    /** The labelled line whose centre is nearest the point, if one is close enough to be what a tap hits. */
    fun labelAt(text: String, x: Double, y: Double): String? =
        lines(text).filter { abs(it.x - x) <= NEAR && abs(it.y - y) <= NEAR }.minByOrNull { abs(it.x - x) + abs(it.y - y) }?.label

    /** What a tap call will land on, as far as the last screen text can tell; null when unknown or not a tap. */
    fun resolve(call: ToolCall, text: String): String? {
        if (call.name != "tap") return null
        val a = call.args
        a["number"]?.jsonPrimitive?.intOrNull?.let { return labelForRef(text, it) }
        a["text"]?.jsonPrimitive?.contentOrNull?.let { return find(text, it)?.label }
        val x = a["x"]?.jsonPrimitive?.doubleOrNull ?: return null
        val y = a["y"]?.jsonPrimitive?.doubleOrNull ?: return null
        return labelAt(text, x, y)
    }
}

/**
 * Wraps the job runner with the "Shall I?" rule (design §5): it resolves what a tap will really
 * hit from the last screen text, asks Risk, and only runs the job if the person said yes.
 */
class ApprovalGuard(
    private val inner: ToolRunner,
    private val ui: AgentUi,
    private val foreground: () -> String?,
    private val screenText: () -> String,
) : ToolRunner {
    override fun run(call: ToolCall): ToolResult {
        val label = ScreenText.resolve(call, screenText())
        if (Risk.needsApproval(call.name, call.args, foreground(), label)) {
            val action = if (call.name == "tap") (if (label != null) "Tap \"$label\"" else "Tap a spot I can't name on the screen") else Jobs.describe(call)
            if (!ui.approve(action, "Ghost checks before anything that cannot be undone.")) return ToolResult(call.id, call.name, GhostAgent.DECLINED)
        }
        return inner.run(call)
    }
}
