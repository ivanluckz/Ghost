package com.ghostprime.connector

import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import org.json.JSONArray
import org.json.JSONObject

// The Assistant tab's agent: runs one request on a background thread, asking the AI (AiClient)
// what to do and doing it on the phone through the same capabilities the laptop uses
// (CommandExecutor: accessibility service + screen capture). The UI hooks run on that thread
// and must hop to the main thread themselves; approve/ask block until the user answers.
class PhoneAgent(
    private val ctx: Context,
    private val provider: Provider,
    private val ui: Ui,
    private val instant: Boolean = false // "Just do it": no commentary, fewer waits and round trips
) {
    interface Ui {
        fun step(label: String): (Boolean, String?) -> Unit
        fun approve(action: String, details: String): Boolean
        fun ask(question: String): String
        /** Called once, before the first step: may hold the agent while the user is still speaking. */
        fun beforeStart() {}
    }

    @Volatile var stopped = false
    private var nodes = JSONArray() // the last read_screen, numbered from 1

    companion object {
        const val MAX_STEPS = 40

        val SYSTEM = """You are Ghost-Prime, an assistant that uses the user's Android phone for them through tools: you can read the screen, tap, type, swipe, press back or home, and open apps.

How to work:
- The Ghost-Prime app itself is usually on screen when you start. Open the app you need with open_app (or press home) before reading the screen.
- Use read_screen to see what's on screen: it lists elements with numbers. Tap by number. Read the screen again after anything changes, because the numbers change.
- Use screenshot when the layout matters or read_screen shows little (games, maps, images).
- Call request_approval before anything irreversible, that spends money, or that speaks for the user: buying, paying, sending messages, posting, calling someone, deleting, changing account settings. Say exactly what will happen.
- Use ask_user for passwords, codes, or choices only the user can make. Never invent personal details.
- When done, answer briefly in plain words: what you did and what you found."""

        val INSTANT_NOTE = """

INSTANT MODE is ON (chosen by the user): do it, don't talk about it.
- Your first output is a tool call. No greeting, no plan, no commentary between steps.
- Take the shortest path: open a link directly when you know it, and put steps that don't depend on each other in one turn.
- After your last action in a turn you get the new screen automatically, so call read_screen only if that one looks unfinished.
- Don't ask questions you can settle with a sensible default. Approvals still apply: call request_approval exactly as described above.
- When it worked, your whole reply is "Done." If the user asked for information, reply with only the answer. If something failed or was not done, say what in one short sentence."""

        // What each action leaves on screen is unknown to the model until it looks again.
        private val CHANGES_SCREEN = setOf("tap", "type", "swipe", "press", "open_app", "wait")

        private fun p(type: String, description: String? = null) =
            JSONObject().put("type", type).apply { if (description != null) put("description", description) }

        val TOOLS = listOf(
            ToolDef("read_screen", "List what's on screen now: text, buttons and fields, numbered, with the app's package name."),
            ToolDef("screenshot", "Take a screenshot of the screen (needs screen capture granted)."),
            ToolDef("tap", "Tap an element by number from read_screen, or by its exact text, or at x,y pixels.",
                JSONObject().put("number", p("number")).put("text", p("string")).put("x", p("number")).put("y", p("number"))),
            ToolDef("type", "Type text into the focused field (tap the field first).", JSONObject().put("text", p("string")), listOf("text")),
            ToolDef("swipe", "Swipe to scroll: up shows content further down.",
                JSONObject().put("direction", p("string").put("enum", JSONArray(listOf("up", "down", "left", "right")))), listOf("direction")),
            ToolDef("press", "Press a system button.", JSONObject().put("button", p("string").put("enum", JSONArray(listOf("back", "home", "recents")))), listOf("button")),
            ToolDef("open_app", "Open an installed app by its name (e.g. \"YouTube\"), or open a link (https://…, tel:, mailto:).",
                JSONObject().put("name", p("string")).put("url", p("string"))),
            ToolDef("wait", "Wait a few seconds for something to load.", JSONObject().put("seconds", p("number"))),
            ToolDef("request_approval", "Ask the user to approve an irreversible or sensitive action BEFORE doing it.",
                JSONObject().put("action", p("string")).put("details", p("string")), listOf("action")),
            ToolDef("ask_user", "Ask the user a question and wait for the answer.", JSONObject().put("question", p("string")), listOf("question"))
        )

        // Taps that look irreversible are confirmed even if the model forgot to ask.
        private val RISKY = Regex("\\b(buy|pay|purchase|check ?out|place (your )?order|book now|send|post|publish|reply|delete|remove|uninstall|call|transfer|subscribe)\\b", RegexOption.IGNORE_CASE)
    }

    /** Runs one request to completion and returns the answer. */
    fun run(prompt: String): String {
        provider.user(prompt)
        val system = if (instant) SYSTEM + INSTANT_NOTE else SYSTEM
        var started = false
        repeat(MAX_STEPS) {
            if (stopped) return "Stopped."
            val turn = provider.call(system, TOOLS)
            if (turn.calls.isEmpty()) return turn.text.ifBlank { "(done)" }
            if (!started) { started = true; ui.beforeStart() }
            val results = mutableListOf<ToolResult>()
            for (c in turn.calls) {
                // Every call still gets a result, or the next request is rejected (an unanswered tool call).
                if (stopped) { results += ToolResult(c.id, c.name, "Stopped by the user before this ran.", error = true); continue }
                val done = ui.step(describe(c))
                try {
                    val (text, image) = runTool(c)
                    results += ToolResult(c.id, c.name, text, image)
                    done(true, null)
                } catch (e: Exception) {
                    val msg = e.message ?: e.toString()
                    results += ToolResult(c.id, c.name, "Error: $msg", error = true)
                    done(false, msg)
                }
            }
            // Saves a whole model round trip per step. Only after the turn's last call, because
            // reading the screen renumbers the elements the other calls in this turn refer to.
            val last = results.last()
            if (instant && !stopped && last.name in CHANGES_SCREEN) {
                freshScreen()?.let { results[results.size - 1] = last.copy(text = "${last.text}\n\nThe screen now:\n$it") }
            }
            provider.results(results)
        }
        return "I stopped after $MAX_STEPS steps. Tell me how you'd like to continue."
    }

    private fun label(n: JSONObject) = n.optString("text").ifEmpty { n.optString("desc") }

    private fun describe(c: ToolCall): String {
        val a = c.args
        return when (c.name) {
            "read_screen" -> "Reading the screen"
            "screenshot" -> "Looking at the screen"
            "tap" -> "Tapping " + when {
                a.has("number") -> nodes.optJSONObject(a.optInt("number") - 1)?.let { "\"${label(it)}\"" } ?: "#${a.optInt("number")}"
                a.has("text") -> "\"${a.optString("text")}\""
                else -> "at ${a.optInt("x")},${a.optInt("y")}"
            }
            "type" -> "Typing \"${a.optString("text").take(40)}\""
            "swipe" -> "Swiping ${a.optString("direction")}"
            "press" -> "Pressing ${a.optString("button")}"
            "open_app" -> "Opening ${a.optString("name").ifEmpty { a.optString("url") }}"
            "wait" -> "Waiting"
            "request_approval" -> "Asking you to approve"
            "ask_user" -> "Asking you"
            else -> c.name
        }
    }

    private val declined = "The user declined, so it was NOT done. Do not retry; ask the user how to proceed."

    private fun exec(cmd: String, args: JSONObject = JSONObject()) = CommandExecutor.execute(ctx, cmd, args)

    // The screen after an action, or null when it can't be read (the model then uses read_screen).
    private fun freshScreen(): String? {
        repeat(2) { attempt ->
            val dump = runCatching { exec("uiDump") }.getOrNull()
            val found = dump?.optJSONArray("nodes")
            if (dump != null && found != null && found.length() > 0) {
                nodes = found
                return formatScreen(dump.optString("package"), nodes)
            }
            if (attempt == 0) Thread.sleep(400) // caught between two screens
        }
        return null
    }

    /** Time for the app to react before anyone looks again. */
    private fun settle(ms: Long) = Thread.sleep(if (instant) ms / 2 else ms)

    private fun runTool(c: ToolCall): Pair<String, String?> {
        val a = c.args
        return when (c.name) {
            "read_screen" -> {
                val dump = exec("uiDump")
                nodes = dump.optJSONArray("nodes") ?: JSONArray()
                formatScreen(dump.optString("package"), nodes) to null
            }
            // capture() gives a data URL; the APIs want the bare base64 (they reject "data:image/png;base64,...").
            "screenshot" -> "Screenshot of the screen." to exec("screenshot").getString("image").substringAfter("base64,")
            "tap" -> {
                val (x, y, what) = when {
                    a.has("number") -> {
                        val n = nodes.optJSONObject(a.optInt("number") - 1)
                            ?: throw IllegalArgumentException("No element ${a.optInt("number")}. Call read_screen again: the numbers change when the screen does.")
                        val b = n.getJSONArray("bounds")
                        Triple((b.getInt(0) + b.getInt(2)) / 2f, (b.getInt(1) + b.getInt(3)) / 2f, label(n))
                    }
                    a.has("text") -> Triple(-1f, -1f, a.optString("text"))
                    else -> Triple(a.optDouble("x").toFloat(), a.optDouble("y").toFloat(), "")
                }
                if (RISKY.containsMatchIn(what) && !ui.approve("Tap \"$what\"", "")) return declined to null
                val ok = if (x < 0) exec("tap", JSONObject().put("text", what)).optBoolean("ok")
                else exec("tap", JSONObject().put("x", x).put("y", y)).optBoolean("ok")
                if (!ok) throw IllegalStateException("The tap didn't go through. Read the screen and try again.")
                settle(700) // let the app react before the model looks again
                "Tapped${if (what.isNotEmpty()) " \"$what\"" else ""}." to null
            }
            "type" -> {
                if (!exec("type", JSONObject().put("text", a.optString("text"))).optBoolean("ok"))
                    throw IllegalStateException("No field is focused. Tap the field first, then type.")
                "Typed." to null
            }
            "swipe" -> {
                val dm = ctx.resources.displayMetrics
                val w = dm.widthPixels.toFloat()
                val h = dm.heightPixels.toFloat()
                val (x1, y1, x2, y2) = when (a.optString("direction")) {
                    "down" -> listOf(w / 2, h * 0.3f, w / 2, h * 0.75f)
                    "left" -> listOf(w * 0.8f, h / 2, w * 0.2f, h / 2)
                    "right" -> listOf(w * 0.2f, h / 2, w * 0.8f, h / 2)
                    else -> listOf(w / 2, h * 0.75f, w / 2, h * 0.3f)
                }
                exec("swipe", JSONObject().put("x1", x1).put("y1", y1).put("x2", x2).put("y2", y2).put("durationMs", 350))
                settle(600)
                "Swiped ${a.optString("direction")}." to null
            }
            "press" -> {
                exec("key", JSONObject().put("key", a.optString("button")))
                settle(600)
                "Pressed ${a.optString("button")}." to null
            }
            "open_app" -> {
                val url = a.optString("url")
                if (url.isNotEmpty()) exec("openApp", JSONObject().put("url", url))
                else exec("openApp", JSONObject().put("package", findApp(a.optString("name"))))
                settle(1500)
                "Opened. Read the screen to see it." to null
            }
            "wait" -> {
                Thread.sleep((a.optDouble("seconds", 2.0).coerceIn(0.5, 10.0) * 1000).toLong())
                "Waited." to null
            }
            "request_approval" ->
                (if (ui.approve(a.optString("action"), a.optString("details"))) "Approved. Do exactly this action now." else declined) to null
            "ask_user" -> "The user answered: ${ui.ask(a.optString("question"))}" to null
            else -> throw IllegalArgumentException("Unknown tool ${c.name}")
        }
    }

    // Launchable apps whose name matches best: exact, then starts-with, then contains.
    private fun findApp(name: String): String {
        val pm = ctx.packageManager
        val apps = pm.queryIntentActivities(Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER), PackageManager.MATCH_ALL)
            .map { it.loadLabel(pm).toString() to it.activityInfo.packageName }
        val q = name.trim().lowercase()
        val hit = apps.firstOrNull { it.first.lowercase() == q }
            ?: apps.firstOrNull { it.first.lowercase().startsWith(q) }
            ?: apps.firstOrNull { it.first.lowercase().contains(q) }
            ?: apps.firstOrNull { it.second.lowercase().contains(q.replace(" ", "")) }
        return hit?.second ?: throw IllegalArgumentException("No app called \"$name\" is installed. Installed apps include: " +
            apps.map { it.first }.sorted().take(40).joinToString(", "))
    }

    private fun formatScreen(pkg: String, nodes: JSONArray): String {
        val sb = StringBuilder("App: $pkg\n")
        for (i in 0 until nodes.length()) {
            val n = nodes.getJSONObject(i)
            val kind = when {
                n.optBoolean("editable") -> "field"
                n.optBoolean("clickable") -> "button"
                else -> "text"
            }
            val role = n.optString("role").takeIf { it.isNotEmpty() && kind != "text" }?.let { " ($it)" } ?: ""
            sb.append("[${i + 1}] $kind$role \"${label(n).take(100)}\"\n")
        }
        if (nodes.length() == 0) sb.append("(nothing readable on screen; try screenshot)\n")
        return sb.toString().trim()
    }
}
